import 'dart:async';
import 'dart:typed_data';

import '../../voice/native_trial.dart';
import '../../voice/streaming_asr.dart';
import '../voice_cloud.dart';

/// Uses the exact utterance captured by CallCapture, never a second microphone.
class LocalCallRecognizer implements VoiceCloud {
  LocalCallRecognizer(this.model, this.trial, {StreamingAsr? decoder}) : _decoder = decoder ?? StreamingAsr();
  final StreamingAsrModel model;
  final NativeTrial trial;
  final StreamingAsr _decoder;
  bool _closed = false;
  Future<void> _tail = Future.value();
  @override
  int get maxSeconds => 110;
  @override
  Future<String> transcribe(Uint8List wav) {
    final result = _tail.then((_) => _recognize(wav));
    _tail = result.then<void>((_) {}, onError: (Object _) {});
    return result;
  }

  Future<String> _recognize(Uint8List wav) async {
    if (_closed) return '';
    // CallCapture.wav always emits a 44-byte PCM header without optional chunks.
    final data = ByteData.sublistView(wav);
    if (wav.length < 44 ||
        wav.length.isOdd ||
        data.getUint32(0) != 0x52494646 ||
        data.getUint32(8) != 0x57415645 ||
        data.getUint32(12) != 0x666d7420 ||
        data.getUint32(16, Endian.little) != 16 ||
        data.getUint16(20, Endian.little) != 1 ||
        data.getUint16(22, Endian.little) != 1 ||
        data.getUint32(24, Endian.little) != 16000 ||
        data.getUint16(34, Endian.little) != 16 ||
        data.getUint32(36) != 0x64617461 ||
        data.getUint32(40, Endian.little) != wav.length - 44) {
      throw const FormatException('通话录音格式不支持');
    }
    if (trial.blocked()) throw const LiveWordsBlocked();
    final proving = !trial.proven;
    if (proving) trial.begin();
    final words = <String>[];
    final sub = _decoder.events.listen((event) {
      if (event is StreamingAsrFinal && event.text.trim().isNotEmpty) words.add(event.text.trim());
    });
    try {
      await _decoder.start(model);
      for (var offset = 44; offset < wav.length && !_closed; offset += 16000) {
        final end = offset + 16000;
        await _decoder.feed(Uint8List.sublistView(wav, offset, end < wav.length ? end : wav.length));
      }
      if (_closed) return '';
      await _decoder.stop();
      if (proving) trial.passed();
      return _closed ? '' : words.join(' ');
    } finally {
      await sub.cancel();
      if (proving) trial.dropped();
      if (_decoder.active) await _decoder.stop(finalize: false);
    }
  }

  Future<void> dispose() async {
    if (_closed) return;
    _closed = true;
    await _tail;
    await _decoder.dispose();
  }
}
