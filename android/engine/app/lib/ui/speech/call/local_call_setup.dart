import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../speech/call/local_recognizer.dart';
import '../../../state/streaming_asr_model_state.dart';

Future<LocalCallRecognizer?> prepareLocalCall(BuildContext context) async {
  final scope = ProviderScope.containerOf(context, listen: false);
  try {
    final store = await scope.read(streamingAsrModelStoreProvider.future);
    var model = await store.installed();
    if (!context.mounted) return null;
    if (model == null) {
      final ready = await showDialog<bool>(
        context: context,
        barrierDismissible: false,
        builder: (_) => const _PrepareDialog(),
      );
      if (!context.mounted || ready != true) return null;
      model = await store.installed();
      if (!context.mounted || model == null) return null;
    }
    if (store.trial.failed) {
      ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('此设备上次识别异常，已暂停本地识别。请在语音设置中重新安装识别模型。')));
      return null;
    }
    return LocalCallRecognizer(model, store.trial);
  } catch (_) {
    if (context.mounted) ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('无法读取语音模型，请检查手机存储。')));
    return null;
  }
}

class _PrepareDialog extends ConsumerWidget {
  const _PrepareDialog();
  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final state = ref.watch(streamingAsrModelProvider);
    final ctl = ref.read(streamingAsrModelProvider.notifier);
    final ready = state.status == StreamingAsrModelStatus.ready && !state.blocked;
    final downloading = state.status == StreamingAsrModelStatus.downloading;
    final failed = state.status == StreamingAsrModelStatus.failed;
    final size = (state.totalBytes / 1000000).ceil();
    return AlertDialog(
      title: const Text('准备语音通话'),
      content: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(switch (state.status) {
            StreamingAsrModelStatus.ready => ready ? '识别模型已就绪。' : '本地识别已暂停，请在语音设置中重新安装模型。',
            StreamingAsrModelStatus.downloading => '正在下载识别模型 · ${(state.fraction * 100).floor()}%',
            StreamingAsrModelStatus.verifying => '正在校验模型…',
            StreamingAsrModelStatus.failed => '下载失败，请检查网络和可用存储后重试。',
            StreamingAsrModelStatus.absent => '首次通话需下载约 $size MB 的识别模型。录音在本机识别，文字发给当前聊天模型。',
            _ => '正在检查语音模型…',
          }),
          if (state.busy) ...[
            const SizedBox(height: 16),
            LinearProgressIndicator(value: downloading ? state.fraction : null),
          ],
        ],
      ),
      actions: [
        TextButton(
          onPressed: () {
            if (downloading) ctl.cancel();
            Navigator.of(context).pop(false);
          },
          child: const Text('取消'),
        ),
        if (ready)
          FilledButton(onPressed: () => Navigator.of(context).pop(true), child: const Text('开始通话'))
        else if (!state.busy && !state.blocked)
          FilledButton(onPressed: ctl.download, child: Text(failed ? '重试' : '下载')),
      ],
    );
  }
}
