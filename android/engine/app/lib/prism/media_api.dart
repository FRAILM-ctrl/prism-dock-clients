import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:math';
import 'dart:typed_data';

import 'package:archive/archive.dart';
import 'package:http/http.dart' as http;

import 'bridge.dart';
import 'client_gateway.dart';
import 'gateway.dart';

enum CreationKind {
  image('images', '图片'),
  video('videos', '视频');

  const CreationKind(this.operation, this.label);
  final String operation, label;
}

class StudioModel {
  StudioModel(this.id, this.kind, this.options);
  final String id;
  final CreationKind kind;
  final Map<String, List<String>> options;

  static List<StudioModel> parse(List<dynamic> rows) {
    final models = <String, StudioModel>{};
    for (final row in rows.whereType<Json>()) {
      final id = row['alias'], ops = row['media_ops'];
      if (id is! String || id.isEmpty || ops is! List) continue;
      for (final kind in CreationKind.values) {
        if (!ops.contains(kind.operation)) continue;
        final options = <String, List<String>>{};
        if (kind == CreationKind.image) {
          options['size'] = ['1024x1024', '1536x1024', '1024x1536'];
          if (row['image_profile'] == 'gpt-image-2') options['quality'] = ['low', 'medium', 'high'];
        } else if (row['video_profile'] case final Json profile) {
          for (final field in ['duration', 'resolution', 'ratio']) {
            final rule = profile[field];
            if (rule is! Json) continue;
            final name = rule['field'] ?? field;
            if (!const {'duration', 'seconds', 'resolution', 'size', 'ratio', 'aspect_ratio'}.contains(name)) continue;
            final items = rule['options'];
            if (items is List && items.isNotEmpty) {
              options[name as String] = items.map((x) => x.toString()).toSet().toList();
            } else if (field == 'duration') {
              final min = rule['min'], max = rule['max'], step = rule['step'] ?? 1;
              if (min is int && max is int && step is int && step > 0 && max >= min && max - min <= 600) {
                options[name as String] = [for (int i = min; i <= max; i += step) '$i'];
              }
            }
          }
        } else {
          options['seconds'] = ['4', '8', '12'];
        }
        models['$kind:$id'] = StudioModel(id, kind, options);
      }
    }
    return models.values.toList();
  }

  Json request(String prompt, Map<String, String> choices) {
    final text = prompt.trim();
    if (text.isEmpty || text.runes.length > 32000) throw const Notice('请输入 1 至 32000 个字符的描述。');
    final data = <String, dynamic>{'model': id, 'prompt': text};
    for (final entry in choices.entries) {
      if (options[entry.key]?.contains(entry.value) != true) throw const Notice('参数与模型不匹配，请重新选择。');
      data[entry.key] = entry.key == 'duration' ? int.parse(entry.value) : entry.value;
    }
    return data;
  }
}

String checkedId(dynamic id) {
  if (id is! String || !RegExp(r'^[a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,99}$').hasMatch(id)) throw const Notice('任务编号异常。');
  return id;
}

class StudioApi {
  StudioApi(this.access, this.client, {this.currentAccess});
  final Future<PrismAccess> Function()? currentAccess;
  final PrismAccess access;
  final http.Client client;
  int get owner => access.session!.id;
  bool _closed = false;
  void close() {
    _closed = true;
    client.close();
  }

  void check() {
    if (_closed || (currentAccess == null && access.expired) || access.session == null) {
      throw const Notice('请重新登录网站账号。');
    }
  }

  Future<http.StreamedResponse> _site(String path, [Json? data]) async {
    check();
    final req = http.Request(data == null ? 'GET' : 'POST', clientUri(prismOrigin, '/site/api/$path'));
    final active = await currentAccess?.call() ?? access;
    check();
    if (active.session?.id != owner) throw const Notice('账号已切换。');
    if (active.device == null || active.routeKey == null || active.routeKey != access.routeKey) {
      throw const Notice('创作需要有效的客户端授权，请刷新网站模型。');
    }
    await active.authorize(req);
    check();
    req.headers['New-Api-User'] = '$owner';
    if (data != null) {
      req.headers['Origin'] = prismOrigin.origin;
      req.headers['Content-Type'] = 'application/json; charset=utf-8';
      req.bodyBytes = utf8.encode(jsonEncode(data));
    }
    final res = await client.send(req).timeout(data == null ? const Duration(seconds: 40) : const Duration(minutes: 5));
    if (res.statusCode < 200 || res.statusCode >= 300) {
      final code = res.statusCode;
      await res.stream.listen(null).cancel();
      throw Notice(switch (code) {
        401 => '登录已过期，请重新登录。',
        403 => '客户端无权限，请检查网站授权。',
        410 => '网站作品已过期。',
        429 => '网站繁忙，请稍后查询。',
        400 => '网站未接受所选参数。',
        _ => '网站请求失败（$code）。',
      }, statusCode: code);
    }
    check();
    return res;
  }

  Future<dynamic> _json(String path, [Json? data]) async {
    final res = await _site(path, data);
    final value = jsonDecode(await limitBytes(res.stream).join().timeout(const Duration(seconds: 40)));
    check();
    return value;
  }

  Future<Map<int, String>> tokens() async {
    check();
    final selected = access.routeKey;
    if (selected == null || access.device == null || access.device!.expired) return {};
    return {selected: 'Prism Dock · Android'};
  }

  int _selected(int token) {
    if (token != access.routeKey) throw const Notice('客户端授权不匹配，请刷新后重试。');
    return token;
  }

  Future<List<StudioModel>> catalog(int token) async =>
      StudioModel.parse(await _json('catalog/${_selected(token)}') as List);
  Future<Json> submit(int token, String reference, CreationKind kind, Json request) async => await _json('tasks', {
    'reference': checkedId(reference),
    'kind': kind.operation,
    'token_id': _selected(token),
    'request': request,
  }) as Json;
  Future<String?> recover(String reference) async {
    final row = await _json('tasks/reference/${checkedId(reference)}') as Json;
    return row['id'] == null ? null : checkedId(row['id']);
  }

  Future<Json> query(String id) async => await _json('tasks/${checkedId(id)}') as Json;

  // Signed object links are capabilities. Never forward the account headers,
  // follow redirects, or persist a link in the local task record.
  Future<http.StreamedResponse> _part(String id, CreationKind kind, Json info) async {
    if (info['kind'] != kind.operation) throw const Notice('作品类型不匹配。');
    if (info['source'] == 'legacy') return _site('tasks/$id/download');
    if (info['source'] != 'r2') throw const Notice('无法识别作品来源。');
    final part = (info['parts'] as List).single as Json;
    final uri = Uri.parse(part['download'] as String);
    final host = kind == CreationKind.image ? 'image.shenqivip.com' : 'video.shenqivip.com';
    final path = uri.pathSegments;
    if (uri.origin != 'https://$host' ||
        uri.userInfo.isNotEmpty ||
        uri.hasQuery ||
        uri.hasFragment ||
        path.length != 5 ||
        path[0] != 'm' ||
        path[1] != id ||
        (kind == CreationKind.video ? path[2] != 'mp4' : !RegExp(r'^image-\d+$').hasMatch(path[2]))) {
      throw const Notice('作品下载地址不匹配。');
    }
    check();
    final res = await client
        .send(
          http.Request(
            'GET',
            clientUri(prismOrigin, '/assets/${kind == CreationKind.image ? "image" : "video"}${uri.path}'),
          )..followRedirects = false,
        )
        .timeout(const Duration(seconds: 45));
    if (res.statusCode != 200) {
      await res.stream.listen(null).cancel();
      throw const Notice('链接已失效，请重新下载。');
    }
    return res;
  }

  Future<String> download(String id, CreationKind kind, String base) async {
    final info = await _json('tasks/${checkedId(id)}/artwork') as Json;
    final response = await _part(id, kind, info);
    final video = kind == CreationKind.video;
    final maxBytes = (video ? 512 : 40) << 20;
    final staging = File('$base.part');
    try {
      final sink = staging.openWrite();
      int total = 0;
      try {
        await for (final chunk in response.stream.timeout(const Duration(seconds: 60))) {
          check();
          total += chunk.length;
          if (total > maxBytes) throw const Notice('作品超过手机单次下载上限。');
          sink.add(chunk);
          await sink.flush();
        }
      } finally {
        await sink.close();
      }
      if (response.contentLength != null && total != response.contentLength) throw const Notice('下载不完整，请重新下载。');
      if (info['source'] == 'r2') {
        final bytes = info['parts'][0]['bytes'];
        if (bytes is int && bytes != total) throw const Notice('下载不完整，请重新下载。');
      }
      if (!video && info['source'] == 'legacy') {
        final zip = ZipDecoder().decodeBytes(await staging.readAsBytes());
        final file = zip.files.where((f) => f.isFile).single;
        if (file.size <= 0 || file.size > maxBytes) throw const Notice('图片大小异常。');
        final raw = file.content;
        await staging.writeAsBytes(raw, flush: true);
      }
      final handle = await staging.open();
      late final Uint8List head;
      try {
        head = await handle.read(16);
      } finally {
        await handle.close();
      }
      final ext = extension(head, video);
      check();
      await staging.rename('$base.$ext');
      return ext;
    } finally {
      if (await staging.exists()) await staging.delete();
    }
  }

  static String extension(Uint8List bytes, bool video) {
    if (bytes.length >= 12) {
      final magic = latin1.decode(bytes);
      if (video && magic.substring(4, 8) == 'ftyp') return 'mp4';
      if (!video) {
        if (magic.startsWith('\x89PNG\r\n\x1a\n')) return 'png';
        if (magic.startsWith('\xff\xd8\xff')) return 'jpg';
        if (magic.startsWith('RIFF') && magic.substring(8, 12) == 'WEBP') return 'webp';
        if (magic.startsWith('GIF8')) return 'gif';
      }
    }
    throw const Notice('文件与作品格式不符，请稍后重新下载。');
  }
}

String newReference() {
  final rng = Random.secure();
  return 'p_${base64Url.encode(List.generate(18, (_) => rng.nextInt(256)))}';
}
