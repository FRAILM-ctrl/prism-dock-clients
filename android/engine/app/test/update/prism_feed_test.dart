import 'dart:convert';
import 'dart:io';

import 'package:dsh_app/prism/update_feed.dart';
import 'package:dsh_app/update/version.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';

import 'prism_fixture.dart';

void main() {
  late TestSigner signer;
  late List<int> manifest;
  late PrismRelease release;

  Future<PrismRelease> verify(List<int> envelope) => PrismRelease.verify(envelope, signer.publicKey);

  setUpAll(() async {
    signer = await TestSigner.create();
    manifest = await signer.manifest();
    release = await verify(manifest);
  });

  test('signature covers original indented UTF-8 bytes, not re-encoded JSON', () async {
    final envelope = jsonDecode(utf8.decode(manifest)) as Map;
    expect(release.notes, fields['notes']);
    expect(release.version.toString(), '0.7.10+26');
    expect(release.newerThan(const AppVersion(0, 7, 9, build: 25)), isTrue);
    expect(release.newerThan(const AppVersion(0, 7, 10, build: 26)), isFalse);
    expect(release.newerThan(const AppVersion(0, 7, 9, build: 27)), isFalse);
    expect(release.newerThan(const AppVersion(0, 8, 0, build: 24)), isFalse);
    expect(release.newerThan(const AppVersion(0, 7, 9)), isFalse);
    final client = MockClient((_) async => http.Response.bytes(manifest, 200));
    await expectLater(PrismUpdateFeed(client: () => client).check(), throwsFormatException);
    for (final change in [
      {'payload': encodeUrl(jsonBytes(fields))},
      {'payload': '${envelope['payload']}='},
      {'signature': '${envelope['signature']}=='},
      {'signature': encodeUrl(List.filled(64, 0))},
      {'signature': 'a+b/'},
      {'extra': 1},
    ]) {
      await expectLater(verify(jsonBytes({...envelope, ...change})), throwsFormatException);
    }
    await expectLater(verify(await signer.sign([255])), throwsFormatException);
  });

  test('strict schema, platform, integers, digest and Unicode note bounds', () async {
    for (final change in <Map<String, Object>>[
      {'schema': 1.0},
      {'schema': 2},
      {'platform': 'windows-x64'},
      for (final value in [0, -1, 2147483648, 26.0, '26']) {'build': value},
      for (final value in [0, -1, (1 << 30) + 1, 5.0, '5']) {'size': value},
      for (final value in ['', ' ', '🪐' * 301]) {'notes': value},
      for (final value in ['A' * 64, '0' * 63, 'g' * 64, 'a' * 65]) {'sha256': value},
      for (final value in ['01.2.3', '1.2.00', '1.2', '1.2.3+4', '999999.0.0', '1.2.-1'])
        {'version': value, 'url': packageUrl.replaceFirst('0.7.10', value)},
    ]) {
      await expectLater(verify(await signer.manifest(change)), throwsFormatException, reason: change.toString());
    }
    expect(
      (await verify(await signer.manifest({'notes': '🪐' * 300, 'size': 1 << 30, 'build': 2147483647})))
          .notes
          .runes
          .length,
      300,
    );
  });

  test('signed URLs are limited to the exact versioned first-party APK', () async {
    for (final url in [
      packageUrl.replaceFirst('https:', 'http:'),
      packageUrl.replaceFirst('.com/', '.com.example/'),
      packageUrl.replaceFirst('.com/', '.com:443/'),
      packageUrl.replaceFirst('//', '//user@'),
      packageUrl.replaceFirst('0.7.10', '0.7.11'),
      packageUrl.replaceFirst('arm64', 'x64'),
      packageUrl.replaceFirst('/android/', '/windows/../android/'),
      '$packageUrl?',
      '$packageUrl#',
      '$packageUrl?download=1',
    ]) {
      await expectLater(verify(await signer.manifest({'url': url})), throwsFormatException);
    }
  });

  test('16 KiB bound applies to streamed and declared lengths before parsing', () async {
    for (final n in [16384, 16385]) {
      final padded = [...manifest, ...List.filled(n - manifest.length, 32)];
      final feed = PrismUpdateFeed(
        key: signer.publicKey,
        client: () => MockClient.streaming(
          (_, _) async =>
              http.StreamedResponse(Stream.fromIterable([padded.sublist(0, 1024), padded.sublist(1024)]), 200),
        ),
      );
      if (n == 16384) {
        expect((await feed.check()).digest, release.digest);
      } else {
        await expectLater(feed.check(), throwsFormatException);
      }
    }
    final feed = PrismUpdateFeed(
      key: signer.publicKey,
      client: () => MockClient.streaming(
        (_, _) async => http.StreamedResponse(Stream.value(manifest), 200, contentLength: 16385),
      ),
    );
    await expectLater(feed.check(), throwsFormatException);
  });

  group('anonymous GET and stream integrity', () {
    late Directory cache;
    setUp(() async => cache = await Directory.systemTemp.createTemp('prism_feed_'));
    tearDown(() async => cache.delete(recursive: true));

    test('two isolated requests, no identity or redirect, progress and bytes match', () async {
      final requests = <String>[];
      var clients = 0;
      final feed = PrismUpdateFeed(
        key: signer.publicKey,
        client: () {
          clients++;
          return MockClient.streaming((req, body) async {
            expect(req.method, 'GET');
            expect(req.headers, {'accept-encoding': 'identity'});
            expect(req.followRedirects, isFalse);
            expect(req.maxRedirects, 0);
            expect(await body.toBytes(), isEmpty);
            requests.add(req.url.toString());
            return requests.length == 1
                ? http.StreamedResponse(Stream.value(manifest), 200, headers: {'set-cookie': 'ignored=1'})
                : http.StreamedResponse(Stream.fromIterable([sample.take(2).toList(), sample.skip(2).toList()]), 200);
          });
        },
      );
      final offer = await feed.check();
      expect(requests, [manifestUrl]);
      final progress = <double>[];
      final file = await feed.download(offer, cache, progress.add);
      expect(requests, [manifestUrl, packageUrl]);
      expect(clients, 2);
      expect(progress, [0.4, 1]);
      expect(await file.readAsBytes(), sample);
      expect(file.path, endsWith('${release.digest}.apk'));
    });

    test('redirects and partial status rejected, no second attempt', () async {
      for (final code in [206, 301, 302, 307, 308, 503]) {
        var count = 0;
        final feed = PrismUpdateFeed(
          key: signer.publicKey,
          client: () => MockClient((_) async {
            count++;
            return http.Response.bytes(manifest, code, headers: {'location': packageUrl});
          }),
        );
        await expectLater(feed.check(), throwsA(isA<HttpException>()));
        await expectLater(feed.download(release, cache, (_) {}), throwsA(isA<HttpException>()));
        expect(count, 2);
      }
    });

    test('a later download cleans only obsolete update files', () async {
      final directory = await Directory('${cache.path}/updates/prism').create(recursive: true);
      final stale = await File('${directory.path}/${'a' * 64}.apk.part').create();
      final other = await File('${directory.path}/keep.txt').create();
      final feed = PrismUpdateFeed(client: () => MockClient((_) async => http.Response.bytes(sample, 200)));
      await feed.download(release, cache, (_) {});
      expect(await stale.exists(), isFalse);
      expect(await other.exists(), isTrue);
    });

    test('short, excessive, corrupted, interrupted and misstated streams leave no file', () async {
      for (final response in [
        http.StreamedResponse(Stream.value([1, 2]), 200),
        http.StreamedResponse(Stream.value([...sample, 6]), 200),
        http.StreamedResponse(Stream.value([1, 2, 3, 4, 0]), 200),
        http.StreamedResponse(Stream.value(sample), 200, contentLength: 6),
        http.StreamedResponse(Stream.error(const SocketException('offline')), 200),
      ]) {
        final feed = PrismUpdateFeed(client: () => MockClient.streaming((_, _) async => response));
        await expectLater(
          feed.download(release, cache, (_) {}),
          throwsA(anyOf(isA<FormatException>(), isA<SocketException>())),
        );
        expect(cache.listSync(recursive: true).whereType<File>(), isEmpty);
      }
    });
  });
}
