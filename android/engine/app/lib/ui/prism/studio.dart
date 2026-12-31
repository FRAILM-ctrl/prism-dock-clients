import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../prism/controller.dart';
import '../../prism/gateway.dart';
import '../../prism/media_api.dart';
import '../../prism/media_jobs.dart';
import '../settings/media_settings_page.dart';
import 'work.dart';

class PrismStudio extends ConsumerWidget {
  const PrismStudio({super.key, this.prompt = ''});
  final String prompt;
  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final account = ref.watch(prismProvider);
    final jobs = account.account ? ref.read(prismProvider.notifier).studio : null;
    return Scaffold(
      appBar: AppBar(
        title: const Text('图像与视频'),
        actions: [
          IconButton(
            tooltip: '第三方服务设置',
            icon: const Icon(Icons.tune_rounded),
            onPressed: () =>
                Navigator.push(context, MaterialPageRoute<void>(builder: (_) => const MediaSettingsPage())),
          ),
        ],
      ),
      body: SafeArea(
        child: jobs == null
            ? const Center(child: Text('请登录 Prism Dock 网站账号'))
            : StudioPanel(key: ObjectKey(jobs), jobs: jobs, prompt: prompt),
      ),
    );
  }
}

class StudioPanel extends StatefulWidget {
  const StudioPanel({super.key, required this.jobs, required this.prompt});
  final StudioJobs jobs;
  final String prompt;
  @override
  State<StudioPanel> createState() => _StudioPanelState();
}

class _StudioPanelState extends State<StudioPanel> {
  StudioJobs get jobs => widget.jobs;
  late final _text = TextEditingController(text: widget.prompt);
  final _catalogs = <int, List<StudioModel>>{};
  int? _token;
  CreationKind _kind = CreationKind.image;
  StudioModel? _model;
  final _options = <String, String>{};
  bool _busy = true, _sending = false;
  String? _error;
  Timer? _timer;
  List<StudioModel> get _models => (_catalogs[_token] ?? const <StudioModel>[]).where((m) => m.kind == _kind).toList();
  @override
  void initState() {
    super.initState();
    unawaited(_load());
    _timer = Timer.periodic(const Duration(seconds: 15), (_) {
      if (WidgetsBinding.instance.lifecycleState != AppLifecycleState.resumed ||
          ModalRoute.of(context)?.isCurrent != true) {
        return;
      }
      for (final j in jobs.jobs) {
        if (!j.busy && j.error == null && j.status == 'submitted') {
          unawaited(jobs.refresh(j));
        }
      }
    });
  }

  @override
  void dispose() {
    _timer?.cancel();
    _text.dispose();
    super.dispose();
  }

  void _choose(CreationKind kind) {
    _kind = kind;
    _options.clear();
    _model = _models.firstOrNull;
  }

  Future<void> _load() async {
    setState(() {
      _busy = true;
      _error = null;
      _model = null;
      _options.clear();
    });
    try {
      await jobs.ready;
      if (!mounted) return;
      final current = jobs.api.access.routeKey;
      if (current == null) throw const Notice('请前往账号页刷新网站模型，确认账号线路可用。');
      _catalogs.clear();
      _token = current;
      _catalogs[current] ??= await jobs.api.catalog(current);
      if (!mounted) return;
      _choose(_kind);
      if (_model == null && _catalogs[current]!.isNotEmpty) _choose(_catalogs[current]!.first.kind);
    } on Notice catch (e) {
      _error = e.text;
    } catch (_) {
      _error = '创作服务暂不可用，请稍后刷新。';
    } finally {
      if (mounted) {
        setState(() {
          _busy = false;
        });
      }
    }
  }

  void _toast(String value) {
    ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(value)));
  }

  Future<void> _submit() async {
    final model = _model, token = _token;
    if (_sending || _busy || model == null || token == null) return;
    final text = _text.text.trim();
    try {
      model.request(text, _options);
    } on Notice catch (e) {
      _toast(e.text);
      return;
    }
    setState(() => _sending = true);
    try {
      final accepted = await showDialog<bool>(
        context: context,
        builder: (c) => AlertDialog(
          title: const Text('确认生成'),
          content: Text(
            '${model.id} · ${model.kind.label}\n使用当前账号，按网站费率计费。${jobs.jobs.any((j) => !j.terminal && j.model == model.id) ? '\n已有同模型任务未完成，继续将创建新任务。' : ''}',
          ),
          actions: [
            TextButton(onPressed: () => Navigator.pop(c, false), child: const Text('取消')),
            FilledButton(onPressed: () => Navigator.pop(c, true), child: const Text('提交一次')),
          ],
        ),
      );
      if (!mounted || accepted != true) return;
      FocusScope.of(context).unfocus();
      await jobs.create(token, model, text, Map.of(_options));
    } on Notice catch (e) {
      if (mounted) _toast(e.text);
    } finally {
      if (mounted) setState(() => _sending = false);
    }
  }

  Widget _selector<T extends Object>(String label, T? selected, Map<T, String> labels, ValueChanged<T> changed) {
    return Padding(
      padding: const EdgeInsets.only(bottom: 12),
      child: InputDecorator(
        decoration: InputDecoration(labelText: label, border: const OutlineInputBorder(), isDense: true),
        child: DropdownButtonHideUnderline(
          child: DropdownButton<T>(
            isExpanded: true,
            isDense: true,
            value: selected,
            items: [
              for (final item in labels.entries)
                DropdownMenuItem<T>(
                  value: item.key,
                  child: Text(item.value, overflow: TextOverflow.ellipsis),
                ),
            ],
            onChanged: _busy || _sending
                ? null
                : (value) {
                    if (value != null) changed(value);
                  },
          ),
        ),
      ),
    );
  }

  static const _titles = {
    'size': '尺寸',
    'quality': '画质',
    'seconds': '时长（秒）',
    'duration': '时长（秒）',
    'resolution': '分辨率',
    'ratio': '画幅',
    'aspect_ratio': '画幅',
  };
  static const _labels = {'low': '低', 'medium': '中', 'high': '高'};
  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return Center(
      child: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 680),
        child: ListenableBuilder(
          listenable: jobs,
          builder: (context, _) => ListView(
            padding: const EdgeInsets.fromLTRB(16, 8, 16, 30),
            children: [
              SegmentedButton<CreationKind>(
                segments: const [
                  ButtonSegment(value: CreationKind.image, icon: Icon(Icons.image_outlined), label: Text('生成图片')),
                  ButtonSegment(value: CreationKind.video, icon: Icon(Icons.movie_outlined), label: Text('生成视频')),
                ],
                selected: {_kind},
                onSelectionChanged: _busy || _sending ? null : (v) => setState(() => _choose(v.single)),
              ),
              const SizedBox(height: 16),
              TextField(
                controller: _text,
                enabled: !_sending,
                minLines: 4,
                maxLines: 9,
                decoration: InputDecoration(
                  filled: true,
                  fillColor: theme.colorScheme.surfaceContainerLow,
                  hintText: _kind == CreationKind.image ? '描述主体、构图和光线…' : '描述动作、镜头和场景变化…',
                  border: OutlineInputBorder(borderRadius: BorderRadius.circular(18), borderSide: BorderSide.none),
                ),
              ),
              const SizedBox(height: 20),
              if (_busy)
                const LinearProgressIndicator()
              else if (_model != null) ...[
                _selector<StudioModel>(
                  '生成模型',
                  _model,
                  {for (final m in _models) m: m.id},
                  (v) => setState(() {
                    _model = v;
                    _options.clear();
                  }),
                ),
                for (final option in _model!.options.entries)
                  _selector<String>(
                    _titles[option.key] ?? option.key,
                    _options[option.key] ?? '',
                    {'': '模型默认', for (final x in option.value) x: _labels[x] ?? x},
                    (v) => setState(() {
                      if (v.isEmpty) {
                        _options.remove(option.key);
                      } else {
                        _options[option.key] = v;
                      }
                    }),
                  ),
                FilledButton.icon(
                  onPressed: _sending ? null : _submit,
                  icon: const Icon(Icons.auto_awesome_outlined),
                  label: Text(_sending ? '正在提交…' : '生成${_kind.label}'),
                ),
              ] else
                Text(_error ?? '当前账号没有授权的${_kind.label}模型。'),
              Row(
                children: [
                  Expanded(child: Text('网站按模型计费 · 成品保存到本机', style: theme.textTheme.bodySmall)),
                  IconButton(
                    tooltip: '刷新网站目录',
                    onPressed: _busy || _sending ? null : () => _load(),
                    icon: const Icon(Icons.refresh_rounded),
                  ),
                ],
              ),
              const Divider(),
              const SizedBox(height: 8),
              Text('本机作品', style: theme.textTheme.titleMedium),
              if (jobs.jobs.isEmpty)
                const Padding(padding: EdgeInsets.symmetric(vertical: 16), child: Text('生成的作品和任务将显示在这里。')),
              for (final job in jobs.jobs) StudioWork(key: ValueKey(job.reference), jobs: jobs, job: job),
            ],
          ),
        ),
      ),
    );
  }
}
