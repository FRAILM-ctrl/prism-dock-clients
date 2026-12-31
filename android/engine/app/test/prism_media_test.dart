import 'dart:convert';
import 'dart:io';

import 'package:archive/archive.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:dsh_app/prism/account.dart';
import 'package:dsh_app/prism/bridge.dart';
import 'package:dsh_app/prism/gateway.dart';
import 'package:dsh_app/prism/media_api.dart';
import 'package:dsh_app/prism/media_jobs.dart';

import 'package:dsh_app/prism/client_gateway.dart';

import 'prism_proof_fixture.dart';

late ClientDevice device;

final sample = [
  {
    'alias': 'image-a',
    'media_ops': ['images'],
    'image_profile': 'gpt-image-2',
  },
  {
    'alias': 'video-b',
    'media_ops': ['videos'],
    'video_profile': {
      'duration': {'field': 'duration', 'min': 4, 'max': 8, 'step': 2},
      'resolution': {
        'options': ['720p'],
      },
    },
  },
  {'alias': 'video-closed', 'media_ops': []},
  {
    'alias': 'edit',
    'media_ops': ['image_edits'],
  },
];
http.Response reply(Object data) => http.Response.bytes(utf8.encode(jsonEncode(data)), 200);
StudioApi service(Future<http.Response> Function(http.Request) send, {int owner = 71}) => StudioApi(
  PrismAccess.account(AccountSession(owner, 'test', 'session-demo', 'sid'), routeKey: 7, device: device),
  MockClient((r) async {
    expect(r.url.origin, prismOrigin.origin);
    expect(r.url.path, startsWith('$clientPath/'));
    if (r.url.path.startsWith('$clientPath/assets/')) {
      for (final header in ['Authorization', 'DPoP', 'New-Api-User', 'X-Auth-Session', 'Cookie']) {
        expect(r.headers.containsKey(header), isFalse);
      }
    } else {
      expect(await verifyProof(r, session: 'session-demo'), device.id);
    }
    return send(r);
  }),
);
final png = base64Decode(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=',
);
final mp4 = latin1.encode('\x00\x00\x00\x18ftypisom\x00\x00\x00\x01isomiso2');
void main() {
  test('media-only website account never registers a generation model as chat', () {
    expect(
      Model.accountCatalog({
        'success': true,
        'data': ['gpt-image-2', 'sora'],
        'supported_endpoint_types': {
          'gpt-image-2': ['image-generation'],
          'sora': ['openai-video'],
        },
      }),
      isEmpty,
    );
    expect(
      () => Model.accountCatalog({
        'success': true,
        'data': ['unavailable'],
        'supported_endpoint_types': {},
      }),
      throwsA(isA<Notice>()),
    );
  });
  late Directory folder;
  setUp(() async {
    device = (await ClientDevice.create()).approved(DateTime.now().millisecondsSinceEpoch ~/ 1000 + 3600);
    folder = await Directory.systemTemp.createTemp('prism-art-test-');
  });
  tearDown(() async {
    await folder.delete(recursive: true);
  });
  test('catalog restricts capabilities, duration steps and profile choices', () async {
    final api = service((r) async {
      expect(r.headers['New-Api-User'], '71');
      expect(r.headers['Authorization'], 'Bearer session-demo');
      expect(r.followRedirects, isFalse);
      expect(r.url.path, '$clientPath/site/api/catalog/7');
      return reply(sample);
    });
    addTearDown(api.close);
    expect(await api.tokens(), {7: 'Prism Dock · Android'});
    await expectLater(api.catalog(19), throwsA(isA<Notice>()));
    await expectLater(api.submit(19, 'bad', CreationKind.image, {}), throwsA(isA<Notice>()));
    final items = await api.catalog(7);
    expect(items.map((m) => m.id), ['image-a', 'video-b']);
    expect(items.last.request('  hello ', {'duration': '6', 'resolution': '720p'}), {
      'prompt': 'hello',
      'model': 'video-b',
      'duration': 6,
      'resolution': '720p',
    });
    expect(() => items.last.request('hello', {'duration': '5'}), throwsA(isA<Notice>()));
    expect(() => items.first.request('hello', {'resolution': '720p'}), throwsA(isA<Notice>()));
    expect(() => items.first.request(' ', {}), throwsA(isA<Notice>()));
  });
  test('lost video response: reload owner receipt, query and download without posting twice', () async {
    int post = 0;
    String? ref;
    final requests = <String>[];
    Future<http.Response> send(http.Request r) async {
      requests.add(r.url.path);
      if (r.method == 'POST') {
        post++;
        expect(r.url.path, '$clientPath/site/api/tasks');
        expect(r.headers['Origin'], prismOrigin.origin);
        final data = jsonDecode(utf8.decode(r.bodyBytes));
        ref = data['reference'];
        expect(data['kind'], 'videos');
        expect(data['token_id'], 7);
        throw const SocketException('lost');
      }
      if (r.url.path == '$clientPath/site/api/tasks/reference/$ref') return reply({'id': 'video1'});
      if (r.url.path == '$clientPath/site/api/tasks/video1') {
        return reply({'id': 'video1', 'kind': 'videos', 'token_id': 7, 'status': 'done'});
      }
      if (r.url.path.endsWith('/artwork')) {
        return reply({
          'kind': 'videos',
          'source': 'r2',
          'parts': [
            {'bytes': mp4.length, 'download': 'https://video.shenqivip.com/m/video1/mp4/2000/signed'},
          ],
        });
      }
      expect(r.url.path, startsWith('$clientPath/assets/video/m/'));
      expect(r.headers.containsKey('Authorization'), isFalse);
      expect(r.headers.containsKey('New-Api-User'), isFalse);
      expect(r.followRedirects, isFalse);
      return http.Response.bytes(mp4, 200);
    }

    final first = StudioJobs(service(send));
    await first.load(folder);
    await first.create(7, StudioModel.parse(sample).last, 'private description', {});
    expect(first.jobs.single.id, isNull);
    expect(first.jobs.single.error, isNotNull);
    final receipt = await File('${first.base(first.jobs.single)}.json').readAsString();
    expect(receipt, isNot(contains('private description')));
    expect(receipt, isNot(contains('session-demo')));
    first.dispose();
    final other = StudioJobs(service(send, owner: 72));
    await other.load(folder);
    expect(other.jobs, isEmpty);
    other.dispose();
    final next = StudioJobs(service(send));
    addTearDown(next.dispose);
    await next.load(folder);
    final job = next.jobs.single;
    await Future.wait([next.refresh(job), next.refresh(job)]);
    expect(job.error, isNull);
    expect(job.extension, 'mp4');
    expect(await next.file(job).readAsBytes(), mp4);
    expect(post, 1);
    expect(requests.length, 5);
    await next.refresh(job);
    expect(requests.length, 5);
  });
  test('image archive: only authorized result written; bad host and short content can retry GET only', () async {
    int attempt = 0, post = 0;
    final jobs = StudioJobs(
      service((r) async {
        if (r.method == 'POST') {
          post++;
          expect(jsonDecode(r.body)['request']['quality'], 'high');
          return reply({'id': 'art', 'token_id': 7, 'kind': 'images', 'status': 'done'});
        }
        if (r.url.path.endsWith('/artwork')) {
          attempt++;
          final host = attempt == 1 ? 'wrong.invalid' : 'image.shenqivip.com';
          return reply({
            'kind': 'images',
            'source': 'r2',
            'parts': [
              {'bytes': png.length, 'download': 'https://$host/m/art/image-0/2000/test'},
            ],
          });
        }
        expect(r.url.path, startsWith('$clientPath/assets/image/m/'));
        expect(r.headers.containsKey('Authorization'), isFalse);
        return http.Response.bytes(attempt == 2 ? png.sublist(0, 14) : png, 200);
      }),
    );
    addTearDown(jobs.dispose);
    await jobs.load(folder);
    await jobs.create(7, StudioModel.parse(sample).first, 'draw', {'quality': 'high'});
    final job = jobs.jobs.single;
    expect(job.error, isNotNull);
    expect(job.extension, isNull);
    await jobs.refresh(job);
    expect(job.extension, isNull);
    expect(await File('${jobs.base(job)}.part').exists(), isFalse);
    await jobs.refresh(job);
    expect(job.error, isNull);
    expect(await jobs.file(job).readAsBytes(), png);
    expect(post, 1);
  });
  test('legacy single-image zip saved by content, not remote filename', () async {
    final archive = Archive()..addFile(ArchiveFile('untrusted-name.png', png.length, png));
    final api = service(
      (r) async => r.url.path.endsWith('/artwork')
          ? reply({'kind': 'images', 'source': 'legacy'})
          : http.Response.bytes(ZipEncoder().encode(archive), 200),
    );
    addTearDown(api.close);
    final base = '${folder.path}/safe';
    expect(await api.download('image1', CreationKind.image, base), 'png');
    expect(await File('$base.png').readAsBytes(), png);
    expect(await File('${folder.path}/untrusted-name.png').exists(), isFalse);
  });
  test('task mismatch, invalid path, retired session and redirects stop before a download', () async {
    int count = 0;
    final api = service((r) async {
      count++;
      return http.Response('', 302, headers: {'location': 'https://wrong.invalid'});
    });
    await expectLater(api.query('../task'), throwsA(isA<Notice>()));
    await expectLater(api.query('valid'), throwsA(isA<Notice>()));
    api.close();
    await expectLater(api.tokens(), throwsA(isA<Notice>()));
    expect(count, 1);
    final jobs = StudioJobs(
      service((r) async => reply({'id': 'art', 'kind': 'images', 'token_id': 13, 'status': 'done'})),
    );
    addTearDown(jobs.dispose);
    await jobs.load(folder);
    await jobs.create(7, StudioModel.parse(sample).first, 'hi', {});
    expect(jobs.jobs.single.error, contains('不匹配'));
    expect(jobs.jobs.single.id, isNull);
  });
}
