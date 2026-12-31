import 'dart:io';
import 'dart:typed_data';

import 'package:dsh_app/speech/call/local_recognizer.dart';
import 'package:dsh_app/speech/call/voice_call.dart';
import 'package:dsh_app/speech/speech_audio.dart';
import 'package:dsh_app/voice/native_trial.dart';
import 'package:dsh_app/voice/streaming_asr.dart';
import 'package:flutter_test/flutter_test.dart';

import 'speech_fakes.dart';

class _Decoder implements StreamingAsrDecoder {
  _Decoder(StreamingAsrModel model);
  int count = 0;
  @override
  String text = '';
  @override
  bool get isEndpoint => count == 1;
  @override
  void feed(Float32List samples) {
    if (samples.length != 8000 || samples.first != 0.5) throw StateError('incorrect PCM');
    count++;
    text = count == 1 ? '你好' : 'partial';
  }

  @override
  void reset() {
    text = '';
  }

  @override
  void finish() {
    text = '测试通话';
  }

  @override
  void close() {}
}

Uint8List wav() {
  final bytes = ByteData(32044)
    ..setUint32(0, 0x52494646)
    ..setUint32(4, 32036, Endian.little)
    ..setUint32(8, 0x57415645)
    ..setUint32(12, 0x666d7420)
    ..setUint32(16, 16, Endian.little)
    ..setUint16(20, 1, Endian.little)
    ..setUint16(22, 1, Endian.little)
    ..setUint32(24, 16000, Endian.little)
    ..setUint16(34, 16, Endian.little)
    ..setUint32(36, 0x64617461)
    ..setUint32(40, 32000, Endian.little)
    ..setInt16(44, 16384, Endian.little)
    ..setInt16(16044, 16384, Endian.little);
  return bytes.buffer.asUint8List();
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  late LocalCallRecognizer local;
  late NativeTrial trial;
  setUp(() async {
    final dir = await Directory.systemTemp.createTemp('prism-speech-');
    trial = NativeTrial(dir, 'test');
    local = LocalCallRecognizer(
      const StreamingAsrModel(encoder: 'e', decoder: 'd', joiner: 'j', tokens: 't'),
      trial,
      decoder: StreamingAsr(createDecoder: _Decoder.new),
    );
    addTearDown(() async {
      await local.dispose();
      await dir.delete(recursive: true);
    });
  });
  test('only ordered final segments survive across recordings', () async {
    expect(await local.transcribe(wav()), '你好 测试通话');
    expect(trial.proven, isTrue);
    expect(await local.transcribe(wav()), '你好 测试通话');
  });
  test('malformed audio and failed native trials are never decoded', () async {
    await expectLater(local.transcribe(Uint8List(44)), throwsFormatException);
    trial.begin();
    await expectLater(local.transcribe(wav()), throwsA(isA<LiveWordsBlocked>()));
  });
  test('call audio reaches the current conversation exactly once', () async {
    final audio = FakeAudio();
    final conversation = FakeConversation();
    final call = VoiceCallController(
      audio: audio,
      conversation: conversation,
      recognizer: () async => local,
      voice: () => FakeOut(),
      choices: () async => (bargeIn: true, speaker: true, spokenHint: '', pause: CallPause.quick),
      cutNote: (heard) => '',
      thinkingCue: () async {},
      verbatimInput: () => true,
    );
    addTearDown(call.dispose);
    await call.start();
    audio.emit(const SpeechStart(over: false));
    audio.emit(Utterance(wav(), const Duration(seconds: 1)));
    for (var i = 0; i < 200 && conversation.sent.isEmpty; i++) {
      await Future<void>.delayed(const Duration(milliseconds: 10));
    }
    expect(conversation.sent, hasLength(1));
    expect(conversation.sent.single, contains('你好 测试通话'));
    call.hangUp();
  });
}
