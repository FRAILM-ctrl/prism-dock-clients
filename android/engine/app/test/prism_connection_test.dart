import 'dart:async';
import 'dart:ui' show AppLifecycleState;

import 'package:flutter/widgets.dart' show WidgetsFlutterBinding;

import 'package:dsh_app/prism/gemini.dart';
import 'package:dsh_client/dsh_client.dart' as engine show ModelInfo, ModelCatalog, ModelSelection, ProviderGroup;

import 'dart:convert';

import 'package:dsh_app/prism/account.dart';
import 'package:dsh_app/prism/bridge.dart';
import 'package:dsh_app/prism/relay_failure.dart';
import 'package:dsh_app/prism/controller.dart';
import 'package:dsh_app/prism/gateway.dart';
import 'package:dsh_app/secrets/secure_storage.dart';
import 'package:dsh_app/state/providers_state.dart';
import 'package:dsh_client/dsh_client.dart' show ProviderSettings, ProviderProfile;
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';

import 'package:dsh_app/prism/client_gateway.dart';

import 'prism_proof_fixture.dart';

class _Host implements ProviderBackend {
  _Host({this.isLocal = true});
  @override
  final bool isLocal;
  final profiles = <String, ProviderProfile>{};
  final keys = <String, String>{};
  int revision = 0;
  ProviderSettings get settings => ProviderSettings(profiles: profiles.values.toList(), revision: revision);
  @override
  Future<ProviderSettings> read() async => settings;
  @override
  Future<ProviderSettings> create(ProviderProfile p) async {
    profiles[p.route] = p;
    revision++;
    return settings;
  }

  @override
  Future<ProviderSettings> remove(String id, {int? expectedRevision}) async {
    profiles.remove(id);
    revision++;
    return settings;
  }

  @override
  Future<void> storeKey(String ref, String key) async {
    keys[ref] = key;
  }

  @override
  Future<void> clearKey(String ref) async {
    keys.remove(ref);
  }

  @override
  dynamic noSuchMethod(Invocation call) => super.noSuchMethod(call);
}

class _Vault extends AppSecureStorage {
  String? saved;
  @override
  Future<String?> read({required String key}) async => saved;
  @override
  Future<void> write({required String key, required String? value}) async {
    saved = value;
  }

  @override
  Future<void> delete({required String key}) async {
    saved = null;
  }
}

const endpoints = {
  'gpt-6.3-astra': ['openai-response'],
  'claude-test': ['anthropic'],
  'gemini-test': ['gemini'],
  'qwen-test': ['openai'],
  'gpt-disabled': ['openai'],
  'my-alias': ['gemini'],
};
Json get catalog => {
  'success': true,
  'data': endpoints.keys.toList(),
  'supported_endpoint_types': endpoints,
  'native_playground': true,
};
int get until => DateTime.now().millisecondsSinceEpoch ~/ 1000 + 600;
http.Response ok(Object data) => http.Response(jsonEncode({'success': true, 'data': data}), 200);

class _StalledRelay extends http.BaseClient {
  int calls = 0;
  late final Future<void> aborted;
  @override
  Future<http.StreamedResponse> send(http.BaseRequest request) async {
    calls++;
    aborted = (request as http.AbortableRequest).abortTrigger!;
    throw TimeoutException('synthetic stalled upstream');
  }
}

class _DelayedReply extends http.BaseClient {
  final parts = StreamController<List<int>>();
  int calls = 0;
  @override
  Future<http.StreamedResponse> send(http.BaseRequest request) async {
    calls++;
    expect(request.headers['Accept'], 'text/event-stream');
    return http.StreamedResponse(parts.stream, 200, headers: {'content-type': 'text/event-stream'});
  }
}

void main() {
  // The controller observes app resume; these tests also exercise real loopback HTTP.
  WidgetsFlutterBinding.ensureInitialized();
  test('returning from background renews once without rebuilding the bridge', () async {
    final vault = _Vault(), host = _Host();
    final renewed = Completer<http.Response>();
    final started = Completer<void>();
    var renewals = 0;
    var catalogs = 0;
    final scope = ProviderContainer(
      overrides: [
        providerBackendProvider.overrideWithValue(host),
        prismVaultProvider.overrideWithValue(vault),
        prismClientProvider.overrideWithValue(
          () => MockClient((r) async {
            if (r.url.path == '$clientPath/api/status') {
              return ok({
                'password_login_enabled': true,
                'turnstile_check': false,
                'password_login_encryption_enabled': false,
              });
            }
            if (r.url.path == '$clientPath/api/user/login') {
              return http.Response(
                jsonEncode({
                  'success': true,
                  'data': {
                    'user': {'id': 1, 'username': 'demo'},
                    'token_type': 'Bearer',
                    'access_token': 'short',
                    'access_expires_at': until - 570,
                    'session': {'sid': 'sid', 'expires_at': until},
                  },
                }),
                200,
                headers: {'set-cookie': 'new_api_refresh=sid.first; HttpOnly; Secure'},
              );
            }
            if (r.url.path == '$clientPath/api/user/auth/refresh') {
              renewals++;
              if (!started.isCompleted) started.complete();
              return renewed.future;
            }
            if (r.url.path == '$clientPath/api/client/android/authorize') return approve(r);
            if (r.url.path == '$clientPath/v1/models') {
              catalogs++;
              return http.Response(
                jsonEncode({
                  'data': [
                    {
                      'id': 'gpt-6.3-astra',
                      'supported_endpoint_types': ['openai-response'],
                    },
                  ],
                }),
                200,
              );
            }
            if (r.url.path == '$clientPath/api/user/auth/logout') return ok({});
            fail('unexpected request');
          }),
        ),
      ],
    );
    addTearDown(scope.dispose);
    final ctl = scope.read(prismProvider.notifier);
    await Future<void>.delayed(Duration.zero);
    expect(await ctl.login('demo', 'fixture', () async => null), isTrue);
    final original = ctl.localRelay;
    final binding = WidgetsFlutterBinding.ensureInitialized();
    for (var i = 0; i < 2; i++) {
      binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
      binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    }
    await started.future.timeout(const Duration(seconds: 3));
    renewed.complete(
      http.Response(
        jsonEncode({
          'success': true,
          'data': {
            'user': {'id': 1, 'username': 'demo'},
            'token_type': 'Bearer',
            'access_token': 'new-access',
            'access_expires_at': until,
            'session': {'sid': 'sid', 'expires_at': until},
          },
        }),
        200,
        headers: {'set-cookie': 'new_api_refresh=sid.rotated; HttpOnly; Secure'},
      ),
    );
    await Future<void>.delayed(Duration.zero);
    expect(renewals, 1);
    expect(catalogs, 1);
    expect(ctl.localRelay, same(original));
    expect(PrismAccess.restore(vault.saved!)!.session!.refreshCookie, 'sid.rotated');
    await ctl.logout();
  });
  test('logout while an expired session rotates cannot restore the old account', () async {
    final vault = _Vault(), host = _Host();
    vault.saved = PrismAccess.account(
      AccountSession(1, 'demo', 'old', 'sid', expiresAt: 1, refreshCookie: 'sid.initial', sessionUntil: until),
      routeKey: 9,
    ).encode();
    final entered = Completer<void>(), result = Completer<http.Response>();
    var refreshes = 0;
    final scope = ProviderContainer(
      overrides: [
        providerBackendProvider.overrideWithValue(host),
        prismVaultProvider.overrideWithValue(vault),
        prismClientProvider.overrideWithValue(
          () => MockClient((r) async {
            if (r.url.path == '$clientPath/api/user/auth/logout') return ok({});
            if (r.url.path == '$clientPath/api/user/auth/refresh') {
              refreshes++;
              if (!entered.isCompleted) entered.complete();
              return result.future;
            }
            fail('unexpected account request after logout');
          }),
        ),
      ],
    );
    addTearDown(scope.dispose);
    final ctl = scope.read(prismProvider.notifier);
    await entered.future.timeout(const Duration(seconds: 3));
    await ctl.logout();
    result.complete(
      http.Response(
        jsonEncode({
          'success': true,
          'data': {
            'user': {'id': 1, 'username': 'demo'},
            'token_type': 'Bearer',
            'access_token': 'new-access',
            'access_expires_at': until,
            'session': {'sid': 'sid', 'expires_at': until},
          },
        }),
        200,
        headers: {'set-cookie': 'new_api_refresh=sid.rotated; HttpOnly; Secure'},
      ),
    );
    await Future<void>.delayed(Duration.zero);
    expect(vault.saved, isNull);
    expect(scope.read(prismProvider).connected, isFalse);
    expect(host.keys, isEmpty);
    expect(refreshes, 1);
  });

  for (final failure in [0, 503, 401]) {
    test('cold start with expired access and rotating session: $failure', () async {
      final vault = _Vault(), host = _Host();
      vault.saved = PrismAccess.account(
        AccountSession(1, 'demo', 'old', 'sid', expiresAt: 1, refreshCookie: 'sid.initial', sessionUntil: until),
        routeKey: 9,
      ).encode();
      var rotations = 0;
      var calls = 0;
      final scope = ProviderContainer(
        overrides: [
          providerBackendProvider.overrideWithValue(host),
          prismVaultProvider.overrideWithValue(vault),
          prismClientProvider.overrideWithValue(
            () => MockClient((r) async {
              calls++;
              if (r.url.path == '$clientPath/api/user/auth/refresh') {
                rotations++;
                expect(r.headers['Cookie'], 'new_api_refresh=sid.initial');
                expect(r.headers['Origin'], prismOrigin.origin);
                expect(r.headers['X-Auth-Session'], 'sid');
                expect(r.headers.containsKey('authorization'), isFalse);
                expect(r.followRedirects, isFalse);
                if (failure != 0 && rotations == 1) return http.Response('', failure);
                return http.Response(
                  jsonEncode({
                    'success': true,
                    'data': {
                      'user': {'id': 1, 'username': 'demo'},
                      'token_type': 'Bearer',
                      'access_token': 'new-access',
                      'access_expires_at': until,
                      'session': {'sid': 'sid', 'expires_at': until},
                    },
                  }),
                  200,
                  headers: {
                    'set-cookie': 'new_api_has_session=1; Expires=Thu, 01 Jan 2037 00:00:00 GMT, new_api_refresh=sid.rotated; HttpOnly; Secure',
                  },
                );
              }
              if (r.url.path == '$clientPath/api/user/auth/logout') {
                expect(r.headers['Cookie'], 'new_api_refresh=sid.rotated');
                return ok({});
              }
              expect(r.headers.containsKey('cookie'), isFalse);
              if (r.url.path == '$clientPath/api/client/android/authorize') {
                expect(r.headers['Authorization'], 'Bearer new-access');
                return approve(r);
              }
              if (r.url.path == '$clientPath/v1/models') {
                return http.Response(
                  jsonEncode({
                    'data': [
                      {
                        'id': 'gpt-6.3-astra',
                        'supported_endpoint_types': ['openai-response'],
                      },
                    ],
                  }),
                  200,
                );
              }
              throw StateError('unexpected request');
            }),
          ),
        ],
      );
      addTearDown(scope.dispose);
      final ctl = scope.read(prismProvider.notifier);
      for (int i = 0; i < 80 && scope.read(prismProvider).busy; i++) {
        await Future<void>.delayed(const Duration(milliseconds: 5));
      }
      expect(rotations, 1);
      if (failure == 401) {
        expect(vault.saved, isNull);
        expect(scope.read(prismProvider).connected, isFalse);
        expect(calls, 1);
        return;
      }
      if (failure == 503) {
        expect(vault.saved, contains('sid.initial'));
        expect(scope.read(prismProvider).connected, isTrue);
        await ctl.refresh();
      }
      await Future<void>.delayed(Duration.zero);
      expect(scope.read(prismProvider).ready, isTrue);
      final saved = PrismAccess.restore(vault.saved!)!;
      expect(saved.session!.refreshCookie, 'sid.rotated');
      expect(saved.routeKey, 9);
      expect(rotations, failure == 503 ? 2 : 1);
      await ctl.logout();
      expect(vault.saved, isNull);
    });
  }
  test('login captures only the session cookie and rejects switched identity', () async {
    final api = AccountApi(
      prismOrigin,
      client: MockClient((req) async {
        if (req.url.path == '$clientPath/api/status') {
          return ok({
            'password_login_enabled': true,
            'turnstile_check': false,
            'password_login_encryption_enabled': false,
          });
        }
        final renew = req.url.path.endsWith('/refresh');
        return http.Response(
          jsonEncode({
            'success': true,
            'data': {
              'user': {'id': renew ? 2 : 1, 'username': 'demo'},
              'token_type': 'Bearer',
              'access_token': 'example',
              'access_expires_at': until,
              'session': {'sid': 'sid', 'expires_at': until},
            },
          }),
          200,
          headers: {
            'set-cookie': 'new_api_refresh=sid.login; Path=/api/user/auth; HttpOnly, new_api_has_session=1; Path=/',
          },
        );
      }),
    );
    addTearDown(api.close);
    final session = (await api.login('demo', 'fixture', () async => null))!;
    expect(session.refreshCookie, 'sid.login');
    expect(session.encode(prismOrigin), isNot(contains('new_api_has_session')));
    await expectLater(api.renew(session), throwsA(isA<Notice>().having((e) => e.statusCode, 'status', 401)));
  });

  test('logout presents the current site origin and never follows redirects', () async {
    var calls = 0;
    final api = AccountApi(
      prismOrigin,
      client: MockClient((request) async {
        calls++;
        expect(request.method, 'POST');
        expect(request.url.path, '$clientPath/api/user/auth/logout');
        expect(request.headers['Origin'], prismOrigin.origin);
        expect(request.followRedirects, isFalse);
        return ok({});
      }),
    );
    addTearDown(api.close);
    await api.logout(AccountSession(1, 'test', 'fixture', 'sid', expiresAt: until));
    expect(calls, 1);
  });

  test('Astra header timeout aborts only the stalled request; no automatic replay', () async {
    final host = _Host();
    final client = _StalledRelay();
    final bridge = PrismBridge(
      PrismAccess.key('local'),
      [const Model.routed('gpt-6.3-astra', Wire.responses)],
      () {},
      client: client,
    );
    await bridge.start();
    addTearDown(bridge.close);
    await PrismBridge.sync(host, bridge);
    Future<http.Response> send() => http.post(
      Uri.parse('${bridge.baseUrl}/responses'),
      headers: {'Authorization': 'Bearer ${host.keys.values.single}'},
      body: jsonEncode({'model': 'gpt-6.3-astra', 'input': 'test', 'stream': true}),
    );
    final response = await send();
    expect(response.statusCode, 422);
    final msg = jsonDecode(utf8.decode(response.bodyBytes))['error']['message'] as String;
    expect(shortFailure('HTTP_422', msg), relayHeaderTimeout);
    await client.aborted.timeout(const Duration(seconds: 2));
    expect((await send()).statusCode, 422);
    expect(client.calls, 1);
  });

  test('Astra: HTTP cause survives replay; explicit retry once, no server credentials or extra requests', () async {
    final host = _Host();
    int requests = 0;
    final bridge = PrismBridge(
      PrismAccess.key('local-fixture'),
      Model.accountCatalog(catalog),
      () => fail('expired'),
      client: MockClient((r) async {
        expect(r.url.path, '$clientPath/v1/responses');
        expect(jsonDecode(r.body)['model'], 'gpt-6.3-astra');
        requests++;
        if (requests == 1) {
          return http.Response(
            jsonEncode({
              'error': {'code': 'no_available_channel', 'message': 'private-fixture'},
            }),
            503,
          );
        }
        return http.Response('done', 200);
      }),
    );
    await bridge.start();
    addTearDown(bridge.close);
    await PrismBridge.sync(host, bridge);
    Future<http.Response> send() => http.post(
      Uri.parse('${bridge.baseUrl}/v1/responses'),
      headers: {'Authorization': 'Bearer ${host.keys.values.first}'},
      body: jsonEncode({'model': 'gpt-6.3-astra', 'input': 'test'}),
    );
    final first = await send();
    expect(first.statusCode, 422);
    final message = jsonDecode(utf8.decode(first.bodyBytes))['error']['message'] as String;
    expect(message, contains('HTTP 503'));
    expect(message, contains('暂无可用线路'));
    expect(message, isNot(contains('private-fixture')));
    expect(bridge.allowUserRetry('other'), isFalse);
    expect((await send()).statusCode, 422);
    expect(requests, 1);
    expect(bridge.allowUserRetry(message), isTrue);
    expect(bridge.allowUserRetry(message), isFalse);
    expect((await send()).body, 'done');
    expect(requests, 2);
  });
  for (final upstream in [408, 409, 429, 503]) {
    test('failed POST $upstream cannot be automatically rebilled; different message remains usable', () async {
      int count = 0;
      final host = _Host();
      final bridge = PrismBridge(
        PrismAccess.key('demo'),
        Model.accountCatalog(catalog),
        () => fail('expired'),
        client: MockClient((r) async {
          count++;
          return count == 1 ? http.Response('busy', upstream) : http.Response('done', 200);
        }),
      );
      await bridge.start();
      addTearDown(bridge.close);
      await PrismBridge.sync(host, bridge);
      Future<http.Response> send(String text) => http.post(
        Uri.parse('${bridge.baseUrl}/responses'),
        headers: {'Authorization': 'Bearer ${host.keys.values.first}'},
        body: jsonEncode({'model': 'gpt-6.3-astra', 'input': text}),
      );
      final first = await send('hello');
      expect(first.statusCode, 422);
      expect(first.headers['x-should-retry'], 'false');
      expect(jsonDecode(first.body)['error']['code'], upstream);
      expect((await send('hello')).statusCode, 422);
      expect(count, 1);
      expect((await send('different')).body, 'done');
      expect(count, 2);
    });
  }
  for (final empty in [false, true]) {
    test('first streaming packet precedes EOF; empty 200 becomes explicit failure: empty=$empty', () async {
      final client = _DelayedReply();
      final bridge = PrismBridge(
        PrismAccess.key('test'),
        Model.accountCatalog(catalog),
        () => fail('expired'),
        client: client,
      );
      final host = _Host();
      await bridge.start();
      addTearDown(bridge.close);
      await PrismBridge.sync(host, bridge);
      final req = http.Request('POST', Uri.parse('${bridge.baseUrl}/v1/responses'))
        ..headers['Authorization'] = 'Bearer ${host.keys.values.first}'
        ..body = jsonEncode({'model': 'gpt-6.3-astra', 'stream': true, 'input': 'test'});
      final receive = req.send();
      if (empty) {
        unawaited(client.parts.close());
        final response = await http.Response.fromStream(await receive.timeout(const Duration(seconds: 5)));
        expect(response.statusCode, 422);
        expect(jsonDecode(response.body)['error']['code'], 502);
        expect(jsonDecode(response.body)['error']['type'], 'prism_relay_error');
      } else {
        client.parts.add(utf8.encode('data: first\n\n'));
        try {
          final response = await receive.timeout(const Duration(seconds: 5));
          final lines = StreamIterator(response.stream.transform(utf8.decoder).transform(const LineSplitter()));
          expect(await lines.moveNext().timeout(const Duration(seconds: 5)), isTrue);
          expect(lines.current, 'data: first');
          expect(client.parts.isClosed, isFalse);
          client.parts.add(utf8.encode('data: [DONE]\n\n'));
          await client.parts.close();
          while (await lines.moveNext()) {}
        } finally {
          if (!client.parts.isClosed) unawaited(client.parts.close());
        }
      }
      expect(client.calls, 1);
    });
  }
  test('same account binding keeps separate group aliases in catalog and send, never guesses a suffix', () async {
    final session = AccountSession(17, 'demo', 'session-test', 'sid', expiresAt: until);
    final login = PrismAccess.account(session, routeKey: 54, device: (await ClientDevice.create()).approved(until));
    final sent = <String>[];
    final ids = [
      'claude-opus-5-5@quick',
      'claude-opus-5-5@max-0',
      'deepseek-v4-pro@cn-low',
      'deepseek-v4-pro@cn-pro',
      'gpt-6.3-astra',
    ];
    final client = MockClient((r) async {
      expect(r.followRedirects, isFalse);
      expect(await verifyProof(r), login.device!.id);
      if (r.url.path == '$clientPath/v1/models') {
        return http.Response(
          jsonEncode({
            'data': [
              for (final id in ids)
                {
                  'id': id,
                  'supported_endpoint_types': ['anthropic', 'openai-response', 'openai'],
                },
            ],
          }),
          200,
        );
      }
      final id = jsonDecode(r.body)['model'] as String;
      expect(
        r.url.path.substring(clientPath.length),
        id.startsWith('claude')
            ? '/v1/messages'
            : id.startsWith('gpt')
            ? '/v1/responses'
            : '/v1/chat/completions',
      );
      sent.add(id);
      return http.Response('done', 200);
    });
    final relay = login.relayAccess();
    final models = await relay.catalog(client);
    expect(login.encode(), isNot(contains('sample-relay-key')));
    expect(PrismAccess.restore(login.encode()!)!.routeKey, 54);
    final host = _Host();
    final bridge = PrismBridge(relay, models, () => fail('expired'), client: client);
    addTearDown(bridge.close);
    await bridge.start();
    await PrismBridge.sync(host, bridge);
    expect(host.profiles.values.expand((p) => p.models).map((x) => x.id), unorderedEquals(ids));
    final headers = {'Authorization': 'Bearer ${host.keys.values.first}'};
    for (final m in models) {
      final suffix = switch (m.wire) {
        Wire.claude => '/v1/messages',
        Wire.responses => '/responses',
        _ => '/chat/completions',
      };
      final res = await http.post(
        Uri.parse(bridge.baseUrl + suffix),
        headers: headers,
        body: jsonEncode({'model': m.id}),
      );
      expect(res.statusCode, 200);
    }
    final missing = await http.post(
      Uri.parse('${bridge.baseUrl}/v1/messages'),
      headers: headers,
      body: jsonEncode({'model': 'claude-opus-5-5@kiro'}),
    );
    expect(missing.statusCode, 403);
    expect(sent, unorderedEquals(ids));
  });
  test('site auth preserves the complete key and distinguishes a masked display value', () async {
    final req = http.Request('GET', clientUri(prismOrigin, '/v1/models'));
    await PrismAccess.key(' Bearer sk-examplefullkey-42 ').authorize(req);
    expect(req.headers['Authorization'], 'Bearer sk-examplefullkey-42');
    expect(req.headers.containsKey('New-Api-User'), isFalse);
    expect(() => PrismAccess.key('sk-demo**********1234'), throwsA(isA<Notice>()));
    final user = http.Request('GET', clientUri(prismOrigin, '/api/user/models'));
    await PrismAccess.account(const AccountSession(123, 'demo', 'session', 'sid')).authorize(user);
    expect(user.headers['New-Api-User'], '123');
  });
  test('multiple advertised protocols: prefer each model family regardless of order', () {
    const expected = {
      'OpenAI/GPT-6.3-astra': Wire.responses,
      'gpt-5.4': Wire.responses,
      'anthropic/Claude-4': Wire.claude,
      'google/Gemini-3-pro': Wire.gemini,
      'deepseek-v4': Wire.chat,
      'Qwen3.5': Wire.chat,
    };
    const types = ['openai', 'anthropic', 'gemini', 'openai-response'];
    final account = Model.accountCatalog({
      'success': true,
      'native_playground': true,
      'data': expected.keys.toList(),
      'supported_endpoint_types': {for (final id in expected.keys) id: types},
    });
    final key = Model.catalog({
      'data': [
        for (final id in expected.keys) {'id': id, 'supported_endpoint_types': types},
      ],
    });
    for (final models in [account, key]) {
      expect({
        for (final m in models)
          if (!m.blocked) m.id: m.wire,
      }, expected);
    }
    final disabled = Model.catalog({
      'data': [
        for (final id in ['gpt-6.3-astra', 'Claude-4', 'Gemini-3'])
          {
            'id': id,
            'supported_endpoint_types': ['openai'],
          },
      ],
    });
    expect(disabled.where((m) => !m.blocked), isEmpty);
  });
  test('website default uses live catalog and preserves a valid website preference', () {
    const astra = engine.ModelInfo(provider: 'prism-dock-responses', id: 'gpt-6.3-astra', name: 'Astra');
    const domestic = engine.ModelInfo(provider: 'prism-dock-chat', id: 'qwen-test', name: 'Qwen');
    const previous = engine.ModelSelection(provider: 'deepseek-official', model: 'old');
    const choice = engine.ModelSelection(provider: 'prism-dock-chat', model: 'qwen-test');
    engine.ModelCatalog list(engine.ModelSelection selection, {bool hasAstra = true}) => engine.ModelCatalog(
      defaultSelection: selection,
      routableProviders: const [],
      failures: const [],
      groups: [
        const engine.ProviderGroup('prism-dock-chat', 'Chat', [domestic]),
        if (hasAstra) const engine.ProviderGroup('prism-dock-responses', 'Responses', [astra]),
      ],
    );
    expect(prismDefault(null), isNull);
    expect(prismDefault(list(previous))?.model, astra.id);
    expect(prismDefault(list(choice)), same(choice));
    expect(prismDefault(list(previous, hasAstra: false))?.model, domestic.id);
  });
  test('Gemini retains system instruction, tool name and tool result', () {
    final adapter = GeminiAdapter();
    final request = adapter.request({
      'messages': [
        {'role': 'system', 'content': 'instructions'},
        {'role': 'user', 'content': 'task'},
        {
          'role': 'assistant',
          'tool_calls': [
            {
              'id': 'local-1',
              'function': {'name': 'draw', 'arguments': '{}'},
            },
          ],
        },
        {'role': 'tool', 'tool_call_id': 'local-1', 'content': 'file saved'},
      ],
      'tools': [
        {
          'type': 'function',
          'function': {
            'name': 'draw',
            'parameters': {'type': 'object'},
          },
        },
      ],
    });
    expect(request['systemInstruction']['parts'][0]['text'], 'instructions');
    expect(request['contents'][2]['parts'][0]['functionResponse']['name'], 'draw');
    expect(request['contents'][2]['parts'][0]['functionResponse']['response']['result'], 'file saved');
    expect(request['tools'][0]['functionDeclarations'][0]['name'], 'draw');
  });
  test('website login with 2FA, cancellation, secure restore, logout and stale access', () async {
    final host = _Host(), vault = _Vault();
    final requests = <String>[];
    final scope = ProviderContainer(
      overrides: [
        providerBackendProvider.overrideWithValue(host),
        prismVaultProvider.overrideWithValue(vault),
        prismClientProvider.overrideWithValue(
          () => MockClient((r) async {
            requests.add(r.url.path);
            expect(r.url.origin, prismOrigin.origin);
            expect(r.followRedirects, isFalse);
            switch (r.url.path) {
              case '$clientPath/api/status':
                return ok({
                  'password_login_enabled': true,
                  'password_login_encryption_enabled': false,
                  'turnstile_check': false,
                });
              case '$clientPath/api/user/login':
                return ok({
                  'require_verification': true,
                  'flow_token': 'test-flow',
                  'methods': [
                    {'method': '2fa', 'available': true},
                  ],
                });
              case '$clientPath/api/user/login/verify':
                expect(jsonDecode(r.body)['code'], '000000');
                return ok({
                  'user': {'id': 1, 'username': 'sample'},
                  'token_type': 'Bearer',
                  'session': {'sid': 'test-sid'},
                  'access_token': 'sample-session',
                  'access_expires_at': until,
                });
              case '$clientPath/api/client/android/authorize':
                expect(r.headers['Authorization'], 'Bearer sample-session');
                return approve(r);
              case '$clientPath/v1/models':
                await verifyProof(r);
                return http.Response(
                  jsonEncode({
                    'data': [
                      for (final e in endpoints.entries) {'id': e.key, 'supported_endpoint_types': e.value},
                    ],
                  }),
                  200,
                );
              case '$clientPath/api/user/auth/logout':
                return ok({});
              default:
                throw StateError('unexpected site request');
            }
          }),
        ),
      ],
    );
    addTearDown(scope.dispose);
    final ctl = scope.read(prismProvider.notifier);
    await Future<void>.delayed(Duration.zero);
    expect(await ctl.login('sample', 'dummy-password', () async => null), isFalse);
    expect(vault.saved, isNull);
    expect(await ctl.login('sample', 'dummy-password', () async => '000000'), isTrue);
    await Future<void>.delayed(Duration.zero);
    expect(scope.read(prismProvider).ready, isTrue);
    expect(vault.saved, isNot(contains('dummy-password')));
    expect(PrismAccess.restore(vault.saved!)!.session?.id, 1);
    expect(PrismAccess.restore(vault.saved!)!.routeKey, 9);
    expect(vault.saved, isNot(contains('sample-relay')));
    expect(PrismAccess.restore(jsonEncode({...jsonDecode(vault.saved!) as Map, 'until': 1})), isNull);
    expect(host.keys.values.toSet(), hasLength(1));
    expect(host.keys.values, isNot(contains('sample-session')));
    await ctl.logout();
    await Future<void>.delayed(Duration.zero);
    expect(host.keys, isEmpty);
    expect(host.profiles, isEmpty);
    expect(vault.saved, isNull);
    expect(requests.last, '$clientPath/api/user/auth/logout');
  });
  test('reject failed authorization, cross-site restores and remote hosts', () async {
    final access = PrismAccess.key('dummy');
    expect(PrismAccess.restore(jsonEncode({'key': 'dummy', 'site': 'https://example.invalid'})), isNull);
    expect(() => access.authorize(http.Request('POST', Uri.https('example.invalid', '/'))), throwsA(isA<Notice>()));
    await expectLater(access.catalog(MockClient((r) async => http.Response('', 401))), throwsA(isA<Notice>()));
    await expectLater(PrismBridge.sync(_Host(isLocal: false), null), throwsA(isA<Notice>()));
  });
  for (final account in [true, false]) {
    test('one engine key, four website protocols, deny blocked models and revoke on close, account=$account', () async {
      final access = account
          ? PrismAccess.account(
              AccountSession(1, 'test', 'session', 'sid', expiresAt: until),
              routeKey: 9,
              device: (await ClientDevice.create()).approved(until),
            ).relayAccess()
          : PrismAccess.key('manual');
      final seen = <String>[];
      final client = MockClient((r) async {
        if (account) {
          await verifyProof(r);
          expect(r.headers.containsKey('New-Api-User'), isFalse);
          expect(r.headers.containsKey('X-Auth-Session'), isFalse);
        } else {
          expect(r.headers['Authorization'], 'Bearer manual');
          expect(r.headers.containsKey('DPoP'), isFalse);
        }
        expect(r.url.origin, prismOrigin.origin);
        expect(r.followRedirects, isFalse);
        seen.add(r.url.path);
        // The outbound body contains native fields, not just a rewritten URL.
        final body = jsonDecode(r.body);
        if (r.url.path.endsWith('/responses')) {
          expect(body['input'], 'hello');
          expect(body.containsKey('messages'), isFalse);
        }
        if (r.url.path.endsWith('/messages')) {
          expect(r.headers['anthropic-version'], '2023-06-01');
          expect(body['max_tokens'], 64);
          expect(body['model'], 'claude-test');
        }
        if (r.url.path.endsWith('/chat/completions')) {
          expect(body['model'], 'qwen-test');
        }
        if (r.url.path.contains('streamGenerateContent')) {
          expect(body.containsKey('messages'), isFalse);
        }
        if (r.url.path.contains('streamGenerateContent')) {
          expect(r.url.query, 'alt=sse');
          expect(jsonDecode(r.body)['contents'][0]['parts'][0]['text'], 'hello');
          return http.Response(
            'data: {"candidates":[{"content":{"parts":[{"text":"reply"}]},"finishReason":"STOP"}]}\n\n',
            200,
          );
        }
        return http.Response('reply', 200);
      });
      final host = _Host();
      final bridge = PrismBridge(access, Model.accountCatalog(catalog), () => fail('expired'), client: client);
      addTearDown(bridge.close);
      await bridge.start();
      await PrismBridge.sync(host, bridge);
      expect(host.profiles, hasLength(4));
      expect(bridge.models, hasLength(5));
      expect(host.keys.values.toSet(), hasLength(1));
      final key = host.keys.values.first;
      Future<http.Response> post(String url, String secret, String model) => http.post(
        Uri.parse(url),
        headers: {'Authorization': 'Bearer $secret'},
        body: jsonEncode({
          'model': model,
          'stream': true,
          if (model == 'claude-test') 'max_tokens': 64,
          if (model == 'gpt-6.3-astra')
            'input': 'hello'
          else
            'messages': [
              {'role': 'user', 'content': 'hello'},
            ],
        }),
      );
      final url = '${bridge.baseUrl}/chat/completions';
      expect((await post(url, 'invalid', 'qwen-test')).statusCode, 401);
      expect((await post(url, key, 'gpt-disabled')).statusCode, 403);
      expect((await post(url, key, 'gpt-6.3-astra')).statusCode, 403);
      for (final p in host.profiles.values) {
        final path = p.route.endsWith('responses')
            ? '/responses'
            : p.route.endsWith('claude')
            ? '/v1/messages'
            : '/chat/completions';
        final res = await post('${p.baseUrl}$path', key, p.models.first.id);
        expect(res.statusCode, 200);
        expect(res.body, contains('reply'));
      }
      const prefix = '$clientPath/v1';
      expect(
        seen,
        unorderedEquals([
          '$prefix/responses',
          '$prefix/messages',
          '$prefix/chat/completions',
          '$clientPath/v1beta/models/gemini-test:streamGenerateContent',
        ]),
      );
      final expectedPaths = List<String>.of(seen);
      seen.clear();
      for (final p in host.profiles.values) {
        final alt = p.route.endsWith('responses')
            ? '/v1/responses'
            : p.route.endsWith('claude')
            ? '/messages'
            : '/v1/chat/completions';
        expect((await post(p.baseUrl! + alt, key, p.models.first.id)).statusCode, 200);
      }
      expect(seen, unorderedEquals(expectedPaths));
      bridge.close();
      await expectLater(post(url, key, 'qwen-test'), throwsA(anything));
    });
  }
}
