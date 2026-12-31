import 'dart:async';
import 'dart:convert';

typedef Json = Map<String, dynamic>;

class Notice implements Exception {
  final String text;
  final int? statusCode;
  const Notice(this.text, {this.statusCode});
}

Uri originOf(String address) {
  final uri = Uri.tryParse(address.trim());
  if (uri == null ||
      uri.scheme != 'https' ||
      uri.host.isEmpty ||
      uri.userInfo.isNotEmpty ||
      uri.hasQuery ||
      uri.hasFragment ||
      !['', '/', '/v1', '/v1/'].contains(uri.path)) {
    throw const Notice('请填写 HTTPS 站点地址，不含其他路径或参数。');
  }
  return Uri.parse(uri.origin);
}

enum Wire {
  chat('openai', 'Chat Completions'),
  responses('openai-response', 'Responses'),
  claude('anthropic', 'Claude Messages'),
  gemini('gemini', 'Gemini 原生');

  const Wire(this.endpoint, this.label);
  final String endpoint, label;

  static final domestic = RegExp(
    r'^(deepseek|qwen|qwq|qvq|tongyi|glm|chatglm|zhipu|kimi|moonshot|minimax|abab|doubao|seed|ernie|wenxin|hunyuan|baichuan|yi|internlm|step|stepfun|spark|mimo|ling|longcat|hunyuan|ring|baidu|qianwen|通义|千问|智谱|豆包|混元|文心)(?:$|[-_.:@\d])',
  );
  static Wire? family(String id) {
    // Namespaced IDs, e.g. openai/gpt-6.3-astra, keep their original ID on the wire.
    final name = id.trim().toLowerCase().split('/').last;
    if (RegExp(r'^(?:gpt|chatgpt|codex|o[134])(?:$|[-_.:@\d])').hasMatch(name)) {
      return responses;
    }
    if (RegExp(r'^claude(?:$|[-_.:@\d])').hasMatch(name)) return claude;
    if (RegExp(r'^gemini(?:$|[-_.:@\d])').hasMatch(name)) return gemini;
    if (domestic.hasMatch(name)) return chat;
    return null;
  }
}

class Model {
  final String id;
  final Wire wire;
  final bool legacy, blocked;
  bool get responses => wire == Wire.responses;
  const Model(this.id, bool responses, {this.legacy = false})
    : wire = responses ? Wire.responses : Wire.chat,
      blocked = false;
  const Model.routed(this.id, this.wire, {this.legacy = false, this.blocked = false});
  factory Model.restore(String id, bool responses, [String? saved]) => Model.routed(
    id,
    Wire.family(id) ??
        Wire.values.where((w) => w.name == saved).firstOrNull ??
        (responses ? Wire.responses : Wire.chat),
  );
  static final _astra = RegExp(r'(^|/)gpt-6\.3-astra(-\d{4}-\d{2}-\d{2})?$');
  bool get astra => _astra.hasMatch(id);
  bool get nativeMedia => responses && astra;
  String get protocol => blocked
      ? '${wire.label} · 未开放'
      : legacy
      ? 'Chat · 兼容模式'
      : wire.label;

  static List<Model> accountCatalog(Json body) {
    final names = body['data'];
    if (body['success'] != true || names is! List) {
      throw const Notice('账号模型目录不可用。');
    }
    final ids = names.whereType<String>().where((s) => s.trim().isNotEmpty).toSet().toList()..sort();
    if (ids.isEmpty) throw const Notice('当前账号暂无可用模型，请核对模型权限。');
    // Old servers expose only the original playground Chat endpoint.
    if (!body.containsKey('supported_endpoint_types')) {
      return [
        for (final id in ids)
          Model.routed(
            id,
            Wire.family(id) ?? Wire.chat,
            legacy: true,
            blocked: (Wire.family(id) ?? Wire.chat) != Wire.chat,
          ),
      ];
    }
    final endpoints = body['supported_endpoint_types'];
    if (endpoints is! Json) throw const Notice('账号协议目录异常，请刷新模型。');
    final rows = <Json>[];
    for (final id in ids) {
      final types = endpoints[id];
      if (types is List && types.isNotEmpty) {
        rows.add({'id': id, 'supported_endpoint_types': types});
      }
    }
    // A creator can have a valid site account without any chat routes.
    final types = rows.expand((row) => row['supported_endpoint_types'] as List).whereType<String>().toSet();
    if (types.intersection({'image-generation', 'openai-video'}).isNotEmpty &&
        !Wire.values.any((wire) => types.contains(wire.endpoint))) {
      return const <Model>[];
    }
    return catalog({'data': rows}, account: true, native: body['native_playground'] == true);
  }

  static List<Model> catalog(Json body, {bool account = false, bool native = true}) {
    final routes = <String, Model>{};
    final capabilities = <String, Set<String>>{};
    final data = body['data'];
    if (data is! List || body['error'] != null || body['success'] == false) {
      throw const Notice('未收到有效的模型目录，请检查站点。');
    }
    for (final row in data.whereType<Json>()) {
      final id = row['id'];
      if (id is! String || id.trim().isEmpty) continue;
      final types = row['supported_endpoint_types'];
      if (types != null && types is! List) continue;
      final supported = capabilities.putIfAbsent(id, () => <String>{});
      if (types is List) supported.addAll(types.whereType<String>());
    }
    for (final entry in capabilities.entries) {
      final id = entry.key;
      final types = entry.value;
      final family = Wire.family(id);
      if (types.isNotEmpty && !Wire.values.any((w) => types.contains(w.endpoint))) {
        continue;
      }
      if (family != null) {
        final unavailable =
            (types.isNotEmpty && !types.contains(family.endpoint)) ||
            (!native && (family == Wire.claude || family == Wire.gemini));
        routes[id] = Model.routed(id, family, blocked: unavailable);
      } else {
        for (final wire in [Wire.responses, Wire.chat, Wire.claude, Wire.gemini]) {
          if (types.contains(wire.endpoint) || types.isEmpty && wire == Wire.chat) {
            if (!native && (wire == Wire.claude || wire == Wire.gemini)) continue;
            routes[id] = Model.routed(id, wire);
            break;
          }
        }
      }
    }
    if (routes.isEmpty) {
      throw Notice(account ? '站点未声明可用的账号聊天协议，请刷新模型或切换到 API 密钥。' : '当前密钥没有可用的聊天线路，请核对模型权限。');
    }
    return routes.values.toList()..sort((a, b) {
      if (a.blocked != b.blocked) return a.blocked ? 1 : -1;
      if (a.astra != b.astra) return a.astra ? -1 : 1;
      final order = a.id.compareTo(b.id);
      if (order != 0 || a.responses == b.responses) return order;
      return a.responses ? -1 : 1;
    });
  }
}

Stream<String> limitBytes(Stream<List<int>> source) async* {
  var size = 0;
  await for (final part in source.transform(utf8.decoder)) {
    size += part.length;
    if (size > 8 << 20) throw const Notice('返回内容过大。');
    yield part;
  }
}

Json decodeMap(String data) {
  final item = jsonDecode(data);
  if (item is! Json) throw const Notice('站点返回格式异常。');
  return item;
}
