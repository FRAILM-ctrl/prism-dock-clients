import 'dart:convert';
import 'dart:io';

import 'client_gateway.dart';
import 'gateway.dart';

/// Translate the local pi-ai transport at the boundary; the website only sees
/// Gemini generateContent requests, including function calls and their results.
class GeminiAdapter {
  final _calls = <String, Json>{};
  int _sequence = 0;
  final _prefix = DateTime.now().microsecondsSinceEpoch.toRadixString(36);

  Uri target(Uri origin, String model, {required bool stream}) {
    if (!RegExp(r'^[a-zA-Z0-9_][a-zA-Z0-9_.@-]*(/[a-zA-Z0-9_][a-zA-Z0-9_.@-]*)*$').hasMatch(model)) {
      throw const FormatException();
    }
    return clientUri(origin, '/v1beta/models/$model:${stream ? 'streamGenerateContent?alt=sse' : 'generateContent'}');
  }

  List<Json> _parts(dynamic content) {
    if (content == null || content == '') return [];
    if (content is String) {
      return [
        {'text': content},
      ];
    }
    return [
      for (final item in (content as List).cast<Json>())
        if (item['text'] is String)
          {'text': item['text']}
        else if (item['type'] == 'image_url')
          _image(item['image_url']['url'])
        else
          throw const FormatException(),
    ];
  }

  Json _image(String url) {
    final data = UriData.parse(url);
    if (!data.mimeType.startsWith('image/') || !data.isBase64) throw const FormatException();
    return {
      'inlineData': {'mimeType': data.mimeType, 'data': data.contentText},
    };
  }

  Json request(Json source) {
    final system = <Json>[], turns = <Json>[];
    final names = <String, String>{};
    for (final message in (source['messages'] as List).cast<Json>()) {
      final role = message['role'];
      if (role == 'system' || role == 'developer') {
        system.addAll(_parts(message['content']));
        continue;
      }
      final parts = <Json>[];
      if (role == 'tool') {
        final name = names[message['tool_call_id']] ?? message['name'];
        if (name == null) throw const FormatException();
        parts.add({
          'functionResponse': {
            'name': name,
            'response': {'result': message['content']},
          },
        });
      } else {
        parts.addAll(_parts(message['content']));
        for (final call in (message['tool_calls'] as List? ?? const []).cast<Json>()) {
          final fn = call['function'], id = call['id'] as String;
          names[id] = fn['name'];
          parts.add(
            _calls[id] ??
                {
                  'functionCall': {'name': fn['name'], 'args': jsonDecode(fn['arguments'])},
                },
          );
        }
      }
      if (parts.isEmpty) continue;
      final speaker = role == 'assistant' ? 'model' : 'user';
      if (turns.isNotEmpty && turns.last['role'] == speaker) {
        (turns.last['parts'] as List).addAll(parts);
      } else {
        turns.add({'role': speaker, 'parts': parts});
      }
    }
    final functions = [
      for (final tool in (source['tools'] as List? ?? const []).cast<Json>())
        if (tool['function'] case final Json fn)
          {
            'name': fn['name'],
            if (fn['description'] != null) 'description': fn['description'],
            if (fn['parameters'] != null) 'parametersJsonSchema': fn['parameters'],
          },
    ];
    final max = source['max_completion_tokens'] ?? source['max_tokens'];
    return {
      'contents': turns,
      if (system.isNotEmpty) 'systemInstruction': {'parts': system},
      if (functions.isNotEmpty && source['tool_choice'] != 'none')
        'tools': [
          {'functionDeclarations': functions},
        ],
      'generationConfig': {
        'maxOutputTokens': ?max,
        if (source['temperature'] != null) 'temperature': source['temperature'],
        if (source['top_p'] != null) 'topP': source['top_p'],
      },
    };
  }

  Future<void> reply(Stream<List<int>> source, HttpResponse out, String model, bool stream) async {
    out.headers.set('content-type', stream ? 'text/event-stream; charset=utf-8' : 'application/json; charset=utf-8');
    final id = 'chatcmpl-$_prefix-${++_sequence}';
    final text = StringBuffer(), tools = <Json>[];
    String? finish;
    Json? usage;
    Json wrap(Json delta, String? reason) => {
      'id': id,
      'object': stream ? 'chat.completion.chunk' : 'chat.completion',
      'model': model,
      'created': DateTime.now().millisecondsSinceEpoch ~/ 1000,
      'choices': [
        {'index': 0, if (stream) 'delta': delta else 'message': delta, 'finish_reason': reason},
      ],
      if (reason != null && usage != null) 'usage': usage,
    };
    void emit(Json delta, [String? reason]) => out.write('data: ${jsonEncode(wrap(delta, reason))}\n\n');
    void consume(Json event) {
      if (event['error'] != null || event['promptFeedback']?['blockReason'] != null) throw const FormatException();
      if (event['usageMetadata'] case final Json meta) {
        usage = {
          'prompt_tokens': meta['promptTokenCount'] ?? 0,
          'completion_tokens': (meta['candidatesTokenCount'] ?? 0) + (meta['thoughtsTokenCount'] ?? 0),
          'total_tokens': meta['totalTokenCount'] ?? 0,
        };
      }
      final item = (event['candidates'] as List?)?.firstOrNull;
      if (item == null) return;
      for (final part in (item['content']?['parts'] as List? ?? const []).cast<Json>()) {
        if (part['thought'] == true) continue;
        if (part['text'] case final String value) {
          if (stream) {
            emit({'content': value});
          } else {
            text.write(value);
          }
        }
        if (part['functionCall'] case final Json fn) {
          final key = 'call_${_prefix}_${++_sequence}';
          if (_calls.length >= 128) _calls.remove(_calls.keys.first);
          _calls[key] = part;
          final tool = {
            'id': key,
            'type': 'function',
            'function': {'name': fn['name'], 'arguments': jsonEncode(fn['args'] ?? {})},
          };
          if (stream) {
            emit({
              'tool_calls': [
                {'index': tools.length, ...tool},
              ],
            });
          }
          tools.add(tool);
        }
      }
      if (item['finishReason'] case final String reason) {
        finish = switch (reason) {
          'STOP' => tools.isEmpty ? 'stop' : 'tool_calls',
          'MAX_TOKENS' => 'length',
          _ => 'content_filter',
        };
      }
    }

    if (stream) {
      await for (final line in source.transform(utf8.decoder).transform(const LineSplitter())) {
        if (!line.startsWith('data:')) continue;
        final value = line.substring(5).trim();
        if (value == '[DONE]') break;
        consume(decodeMap(value));
        await out.flush();
      }
      if (finish == null) throw const FormatException();
      emit({}, finish);
      out.write('data: [DONE]\n\n');
    } else {
      consume(decodeMap(await limitBytes(source).join()));
      if (finish == null) throw const FormatException();
      out.write(
        jsonEncode(
          wrap({'role': 'assistant', 'content': text.toString(), if (tools.isNotEmpty) 'tool_calls': tools}, finish),
        ),
      );
    }
  }
}
