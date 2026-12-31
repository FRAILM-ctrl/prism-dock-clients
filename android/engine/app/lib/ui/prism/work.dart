import 'dart:io';

import 'package:flutter/material.dart';

import '../../media/gallery.dart';
import '../../media/video.dart';
import '../../prism/media_api.dart';
import '../../prism/media_jobs.dart';

class StudioWork extends StatelessWidget {
  const StudioWork({super.key, required this.jobs, required this.job});
  final StudioJobs jobs;
  final Creation job;
  Future<void> _export(BuildContext context) async {
    String text;
    try {
      final file = jobs.file(job);
      final name = 'Prism-${job.reference}.${job.extension!}';
      const gallery = MediaChannel();
      if (job.kind == CreationKind.video) {
        await gallery.saveVideoFile(file.path, name: name);
      } else {
        await gallery.saveImage(
          await file.readAsBytes(),
          name: name,
          mime: job.extension == 'jpg' ? 'image/jpeg' : 'image/${job.extension!}',
        );
      }
      text = '已保存到系统相册';
    } catch (_) {
      text = '未能导出，请检查相册权限。作品仍保存在本机。';
    }
    if (context.mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(text)));
  }

  @override
  Widget build(BuildContext context) {
    final ready = job.extension != null;
    final video = job.kind == CreationKind.video;
    return Card(
      margin: const EdgeInsets.only(top: 10),
      clipBehavior: Clip.antiAlias,
      child: Column(
        children: [
          if (ready && !video)
            InkWell(
              onTap: () => showDialog<void>(
                context: context,
                builder: (c) =>
                    Dialog(child: InteractiveViewer(maxScale: 6, child: Image.file(jobs.file(job), cacheWidth: 1920))),
              ),
              child: Image.file(
                jobs.file(job),
                height: 180,
                width: double.infinity,
                cacheWidth: 760,
                fit: BoxFit.contain,
                errorBuilder: (_, e, s) => const Text('本地预览失败'),
              ),
            ),
          ListTile(
            leading: Icon(video ? Icons.movie_outlined : Icons.image_outlined),
            title: Text(job.model, maxLines: 2, overflow: TextOverflow.ellipsis),
            subtitle: Text(job.label + (job.error == null ? '' : '\n${job.error!}')),
            trailing: job.busy
                ? const SizedBox.square(dimension: 18, child: CircularProgressIndicator(strokeWidth: 2))
                : null,
          ),
          if (ready)
            OverflowBar(
              alignment: MainAxisAlignment.end,
              children: [
                if (video)
                  TextButton.icon(
                    onPressed: () => showDialog<void>(
                      context: context,
                      builder: (_) => _Player(file: jobs.file(job)),
                    ),
                    icon: const Icon(Icons.play_arrow),
                    label: const Text('播放'),
                  ),
                TextButton.icon(
                  onPressed: () => _export(context),
                  icon: const Icon(Icons.save_alt),
                  label: const Text('保存到相册'),
                ),
              ],
            )
          else if (!job.terminal && !job.busy)
            TextButton(onPressed: () => jobs.refresh(job), child: Text(job.status == 'done' ? '重新下载' : '查询原任务')),
        ],
      ),
    );
  }
}

class _Player extends StatefulWidget {
  const _Player({required this.file});
  final File file;
  @override
  State<_Player> createState() => _PlayerState();
}

class _PlayerState extends State<_Player> {
  final player = const MediaVideoChannel();
  MediaVideoHandle? _handle;
  bool _error = false;
  @override
  void initState() {
    super.initState();
    _open();
  }

  Future<void> _open() async {
    try {
      final handle = await player.open(widget.file.path);
      if (!mounted) {
        await player.close(handle.texture);
        return;
      }
      setState(() => _handle = handle);
      await player.play(handle.texture);
    } catch (_) {
      if (mounted) setState(() => _error = true);
    }
  }

  @override
  void dispose() {
    if (_handle case final h?) player.close(h.texture);
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final h = _handle;
    return Dialog(
      clipBehavior: Clip.antiAlias,
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          Flexible(
            child: _error
                ? const Text('预览不可用，可保存到相册播放。')
                : h == null
                ? const Center(child: CircularProgressIndicator())
                : AspectRatio(
                    aspectRatio: h.height > 0 && h.width > 0 ? h.width / h.height : 16 / 9,
                    child: Texture(textureId: h.texture),
                  ),
          ),
          OverflowBar(
            children: [
              if (h != null && !_error) ...[
                IconButton(tooltip: '播放', onPressed: () => player.play(h.texture), icon: const Icon(Icons.play_arrow)),
                IconButton(tooltip: '暂停', onPressed: () => player.pause(h.texture), icon: const Icon(Icons.pause)),
                IconButton(
                  tooltip: '重播',
                  onPressed: () async {
                    await player.seek(h.texture, 0);
                    if (mounted) await player.play(h.texture);
                  },
                  icon: const Icon(Icons.replay),
                ),
              ],
              const CloseButton(),
            ],
          ),
        ],
      ),
    );
  }
}
