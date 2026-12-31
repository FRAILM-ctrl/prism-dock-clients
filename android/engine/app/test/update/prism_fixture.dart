import 'dart:convert';

import 'package:crypto/crypto.dart';
import 'package:cryptography/cryptography.dart' show Ed25519, SimpleKeyPair, SimplePublicKey;

const manifestUrl = 'https://download.shenqivip.com/updates/v1/android-arm64.json';
const packageUrl = 'https://download.shenqivip.com/android/Prism-Dock-0.7.10-arm64.apk';
const sample = [1, 2, 3, 4, 5];
final fields = <String, Object>{
  'schema': 1,
  'platform': 'android-arm64',
  'version': '0.7.10',
  'build': 26,
  'url': packageUrl,
  'size': sample.length,
  'sha256': sha256.convert(sample).toString(),
  'notes': '修复连接问题',
};

String encodeUrl(List<int> bytes) => base64Url.encode(bytes).replaceAll('=', '');
List<int> jsonBytes(Object value) => utf8.encode(jsonEncode(value));

class TestSigner {
  final SimpleKeyPair pair;
  final SimplePublicKey publicKey;

  TestSigner._(this.pair, this.publicKey);

  static Future<TestSigner> create() async {
    final pair = await Ed25519().newKeyPair();
    return TestSigner._(pair, await pair.extractPublicKey());
  }

  Future<List<int>> manifest([Map<String, Object> changes = const {}]) =>
      sign(utf8.encode(const JsonEncoder.withIndent('  ').convert({...fields, ...changes})));

  Future<List<int>> sign(List<int> bytes) async {
    final signature = await Ed25519().sign(bytes, keyPair: pair);
    return jsonBytes({'payload': encodeUrl(bytes), 'signature': encodeUrl(signature.bytes)});
  }
}
