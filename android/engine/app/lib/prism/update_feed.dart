import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:crypto/crypto.dart';
import 'package:cryptography/cryptography.dart' show Ed25519, KeyPairType, Signature, SimplePublicKey;
import 'package:http/http.dart' as http;
import 'package:http/io_client.dart';

import '../update/version.dart';

const _origin = 'https://download.shenqivip.com';
const _manifestLimit = 16 * 1024;
final _version = RegExp(r'^(?:0|[1-9][0-9]{0,4})(?:\.(?:0|[1-9][0-9]{0,4})){2}$');

class PrismRelease {
  const PrismRelease._(this.version, this.size, this.digest, this.notes);

  final AppVersion version;
  final int size;
  final String digest;
  final String notes;

  // Never send a caller-supplied URL to the HTTP client, even after verification.
  Uri get apk => Uri.parse('$_origin/android/Prism-Dock-${version.name}-arm64.apk');

  bool newerThan(AppVersion current) =>
      current.build != null && version.build! > current.build! && version.isNewerThan(current);

  static Uint8List _decode(Object? text) {
    if (text is! String || !RegExp(r'^[A-Za-z0-9_-]+$').hasMatch(text)) throw const FormatException();
    final bytes = base64Url.decode(base64Url.normalize(text));
    if (base64Url.encode(bytes).replaceAll('=', '') != text) throw const FormatException();
    return bytes;
  }

  static Future<PrismRelease> verify(List<int> bytes, SimplePublicKey key) async {
    if (bytes.length > _manifestLimit) throw const FormatException();
    final envelope = jsonDecode(utf8.decode(bytes));
    if (envelope is! Map || envelope.length != 2) throw const FormatException();
    final payload = _decode(envelope['payload']);
    final sig = _decode(envelope['signature']);
    if (sig.length != 64 || !await Ed25519().verify(payload, signature: Signature(sig, publicKey: key))) {
      throw const FormatException();
    }
    final data = jsonDecode(utf8.decode(payload));
    if (data
        case {
          'schema': int schema,
          'platform': 'android-arm64',
          'version': String name,
          'build': int build,
          'size': int size,
          'sha256': String digest,
          'notes': String notes,
          'url': String url,
        }
        when schema == 1 &&
            data.length == 8 &&
            _version.hasMatch(name) &&
            build > 0 &&
            build < 0x80000000 &&
            size > 0 &&
            size <= 1 << 30 &&
            RegExp(r'^[0-9a-f]{64}$').hasMatch(digest) &&
            notes.trim().isNotEmpty &&
            notes.runes.length <= 300) {
      final result = PrismRelease._(AppVersion.tryParse(name)!.withBuild(build), size, digest, notes.trim());
      if (url == result.apk.toString()) return result;
    }
    throw const FormatException();
  }
}

class PrismUpdateFeed {
  PrismUpdateFeed({http.Client Function()? client, SimplePublicKey? key})
    : _client = client ?? _anonymous,
      _key =
          key ??
          SimplePublicKey(base64.decode('ogVwY0buoABqfHsOr27nmgmru4noLZsnrJb6hmV2koo='), type: KeyPairType.ed25519);

  final http.Client Function() _client;
  final SimplePublicKey _key;

  static http.Client _anonymous() => IOClient(
    HttpClient()
      ..autoUncompress = false
      ..userAgent = null
      ..connectionTimeout = const Duration(seconds: 10),
  );

  // A fresh client for each GET. No shared cookies, auth, mirrors or redirects.
  Stream<List<int>> _get(Uri url, {int? exact}) async* {
    final client = _client();
    try {
      final request = http.Request('GET', url)
        ..followRedirects = false
        ..maxRedirects = 0
        ..headers['accept-encoding'] = 'identity';
      final response = await client.send(request).timeout(const Duration(seconds: 15));
      if (response.statusCode != 200) throw const HttpException('Update unavailable');
      final declared = response.contentLength;
      final limit = exact ?? _manifestLimit;
      if (declared != null && (declared > limit || exact != null && declared != exact)) {
        throw const FormatException();
      }
      var received = 0;
      await for (final bytes in response.stream.timeout(const Duration(seconds: 25))) {
        received += bytes.length;
        if (received > limit) throw const FormatException();
        yield bytes;
      }
      final expected = exact ?? declared;
      if (expected != null && received != expected) throw const FormatException();
    } finally {
      client.close();
    }
  }

  Future<PrismRelease> check() async {
    final buffer = BytesBuilder(copy: false);
    await _get(Uri.parse('$_origin/updates/v1/android-arm64.json')).forEach(buffer.add);
    return PrismRelease.verify(buffer.takeBytes(), _key);
  }

  Future<File> download(PrismRelease release, Directory cache, void Function(double) progress) async {
    final directory = await Directory('${cache.path}/updates/prism').create(recursive: true);
    final file = File('${directory.path}/${release.digest}.apk');
    final part = File('${file.path}.part');
    // Keep only this release in the dedicated cache, including interrupted transfers.
    await for (final old in directory.list(followLinks: false)) {
      if (old is File &&
          old.path != file.path &&
          RegExp(r'^[0-9a-f]{64}\.apk(?:\.part)?$').hasMatch(old.uri.pathSegments.last)) {
        await old.delete();
      }
    }
    try {
      final output = await part.open(mode: FileMode.write);
      try {
        var received = 0;
        final stream = _get(release.apk, exact: release.size).asyncMap((chunk) async {
          await output.writeFrom(chunk);
          received += chunk.length;
          progress(received / release.size);
          return chunk;
        });
        if ((await sha256.bind(stream).single).toString() != release.digest) throw const FormatException();
      } finally {
        await output.close();
      }
      return await part.rename(file.path);
    } finally {
      if (await part.exists()) await part.delete();
    }
  }
}
