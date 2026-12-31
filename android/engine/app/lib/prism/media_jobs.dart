import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/foundation.dart';
import 'package:path_provider/path_provider.dart';

import 'gateway.dart';
import 'media_api.dart';

class Creation {
  Creation(this.reference, this.kind, this.model, this.token, this.created);
  final String reference, model;
  final CreationKind kind;
  final int token, created;
  String? id, extension;
  String status = 'pending';
  String? error;
  bool busy = false;
  bool get terminal => extension != null || status == 'failed' || status == 'expired';
  String get label => extension != null
      ? '已保存到本机'
      : switch (status) {
          'failed' => '生成失败',
          'expired' => '作品已过期',
          'done' => '等待下载',
          'submitted' => '生成中',
          _ => busy ? '正在确认任务' : '结果待确认，请查询原任务',
        };
  Json toJson() => {
    'ref': reference,
    'kind': kind.name,
    'model': model,
    'token': token,
    'created': created,
    'id': id,
    'status': status,
    'ext': extension,
  };
  static Creation restore(Json data) {
    final row = Creation(
      checkedId(data['ref']),
      CreationKind.values.byName(data['kind']),
      data['model'],
      data['token'],
      data['created'],
    );
    row.id = data['id'] == null ? null : checkedId(data['id']);
    row.status = data['status'];
    if (const {'mp4', 'png', 'jpg', 'webp', 'gif'}.contains(data['ext'])) row.extension = data['ext'];
    return row;
  }
}

/// One small receipt per job. No prompt, bearer token or signed URL goes to disk.
class StudioJobs extends ChangeNotifier {
  StudioJobs(this.api);
  final StudioApi api;
  late Directory folder;
  late final Future<void> ready = load();
  final jobs = <Creation>[];
  bool _closed = false;
  String base(Creation job) => folder.path + Platform.pathSeparator + job.reference;
  File file(Creation job) => File('${base(job)}.${job.extension!}');
  Future<void> load([Directory? root]) async {
    final parent = root ?? await getApplicationSupportDirectory();
    folder = await Directory('${parent.path}/prism-art/${api.owner}').create(recursive: true);
    await for (final entry in folder.list(followLinks: false)) {
      if (entry is! File || !entry.path.endsWith('.json')) continue;
      try {
        final job = Creation.restore(decodeMap(await entry.readAsString()));
        if (entry.uri.pathSegments.last != '${job.reference}.json') continue;
        if (job.extension != null && !await file(job).exists()) job.extension = null;
        jobs.add(job);
      } on FormatException {
        continue;
      } on Notice {
        continue;
      } on TypeError {
        continue;
      } on ArgumentError {
        continue;
      }
    }
    jobs.sort((a, b) => b.created.compareTo(a.created));
    _changed();
  }

  void _changed() {
    if (!_closed) notifyListeners();
  }

  Future<void> _save(Creation job) async {
    final path = '${base(job)}.json';
    final temp = await File('$path.tmp').writeAsString(jsonEncode(job.toJson()), flush: true);
    await temp.rename(path);
  }

  Future<void> create(int token, StudioModel model, String prompt, Map<String, String> choices) async {
    api.check();
    final request = model.request(prompt, choices);
    final job = Creation(newReference(), model.kind, model.id, token, DateTime.now().millisecondsSinceEpoch);
    jobs.insert(0, job);
    await _run(job, () async {
      // Reserve locally before the only potentially billable request.
      await _save(job);
      final result = await api.submit(token, job.reference, job.kind, request);
      await _accept(job, result);
    });
  }

  Future<void> refresh(Creation job) async {
    if (job.busy || job.terminal || _closed) return;
    await _run(job, () async {
      job.id ??= await api.recover(job.reference);
      if (job.id == null) throw const Notice('网站暂未确认，请稍后再查，不会自动重发。');
      if (job.status == 'done') {
        await _download(job);
        return;
      }
      await _accept(job, await api.query(job.id!));
    });
  }

  Future<void> _accept(Creation job, Json data) async {
    final id = checkedId(data['id']);
    if (job.id != null && job.id != id || data['kind'] != job.kind.operation || data['token_id'] != job.token) {
      throw const Notice('返回的任务不匹配。');
    }
    job.id = id;
    job.status = data['archive_status'] == 'failed' ? 'failed' : data['status'] as String;
    await _save(job);
    if (job.status == 'done') await _download(job);
  }

  Future<void> _download(Creation job) async {
    job.extension = await api.download(job.id!, job.kind, base(job));
    await _save(job);
  }

  Future<void> _run(Creation job, Future<void> Function() work) async {
    job.busy = true;
    job.error = null;
    _changed();
    try {
      await work();
    } on Notice catch (e) {
      job.error = e.text;
      if (e.statusCode == 410) {
        job.status = 'expired';
        await _save(job);
      } else if (job.id == null && [400, 401, 403, 422].contains(e.statusCode)) {
        job.status = 'failed';
        await _save(job);
      }
    } on FileSystemException {
      job.error = '本机文件写入失败，请检查可用空间。';
    } catch (_) {
      job.error = '连接或文件异常，请查询原任务，避免重复付费。';
    } finally {
      job.busy = false;
      _changed();
    }
  }

  @override
  void dispose() {
    _closed = true;
    api.close();
    super.dispose();
  }
}
