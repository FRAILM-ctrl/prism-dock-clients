import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../l10n/l10n.dart';
import '../../state/notify_state.dart' show launchNoticeShownProvider;
import '../../state/prism_update.dart';
import '../common/app_dialog.dart';
import '../common/brief_notice.dart';
import '../settings/settings_widgets.dart';

/// Mounted only once onboarding is complete, above both home modes.
class PrismUpdateHost extends ConsumerStatefulWidget {
  const PrismUpdateHost({super.key, required this.child});
  final Widget child;

  @override
  ConsumerState<PrismUpdateHost> createState() => _PrismUpdateHostState();
}

class _PrismUpdateHostState extends ConsumerState<PrismUpdateHost> {
  late final Timer _timer;
  late final AppLifecycleListener _lifecycle;

  @override
  void initState() {
    super.initState();
    _timer = Timer(const Duration(seconds: 6), _check);
    _lifecycle = AppLifecycleListener(onResume: _check);
  }

  void _check() {
    if (!_timer.isActive && updateForeground) unawaited(checkPrismUpdate(context, ref, automatic: true));
  }

  @override
  void dispose() {
    _timer.cancel();
    _lifecycle.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => widget.child;
}

Future<void> checkPrismUpdate(BuildContext context, WidgetRef ref, {bool automatic = false}) async {
  final controller = ref.read(prismUpdateProvider.notifier);
  final result = await controller.check(automatic: automatic);
  if (!context.mounted || !updateForeground || ModalRoute.of(context)?.isCurrent == false) return;
  if (result == PrismCheck.offer) {
    if (automatic) {
      if (View.of(context).viewInsets.bottom > 0) return;
      ref.read(launchNoticeShownProvider.notifier).set(true);
    }
    await _showOffer(context, ref);
  } else if (!automatic && result != PrismCheck.skipped) {
    final l = context.l10n;
    ScaffoldMessenger.maybeOf(context)
        ?.showBriefNotice(result == PrismCheck.current ? l.updateUpToDate : l.updateCheckUnavailable);
  }
}

Future<void> _showOffer(BuildContext context, WidgetRef ref) async {
  final controller = ref.read(prismUpdateProvider.notifier);
  final state = ref.read(prismUpdateProvider);
  if (!updateForeground || controller.presenting || state.release == null || state.step == PrismUpdateStep.checking) {
    return;
  }
  controller.presenting = true;
  try {
    await showAppDialog<void>(context: context, builder: (_) => const _Offer());
  } finally {
    controller.presenting = false;
  }
}

class PrismUpdateTiles extends ConsumerWidget {
  const PrismUpdateTiles({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final state = ref.watch(prismUpdateProvider);
    final l = context.l10n;
    final checking = state.step == PrismUpdateStep.checking;
    return Column(
      mainAxisSize: MainAxisSize.min,
      children: [
        SettingsTile(
          spot: Spots.updateCheck,
          trailing: checking
              ? const SizedBox.square(dimension: 16, child: CircularProgressIndicator(strokeWidth: 2))
              : null,
          onTap: state.busy ? null : () => unawaited(checkPrismUpdate(context, ref)),
        ),
        if (state.release case final release?)
          SettingsTile(
            title: l.prismUpdateOpen,
            value: Text(switch (state.step) {
              PrismUpdateStep.downloading => l.updateTileDownloadingPercent((state.progress * 100).floor()),
              PrismUpdateStep.verifying || PrismUpdateStep.opening => l.updateTileVerifying,
              _ when state.verified => l.updateTileReady,
              _ => l.updateTileNewVersion(release.version.name),
            }),
            onTap: checking ? null : () => unawaited(_showOffer(context, ref)),
          ),
        SettingsSwitchTile(
          spot: Spots.updateAuto,
          subtitle: l.prismUpdateInterval,
          value: state.automatic,
          onChanged: (enabled) async {
            final saved = await ref.read(prismUpdateProvider.notifier).setAutomatic(enabled);
            if (context.mounted && !saved) ScaffoldMessenger.maybeOf(context)?.showBriefNotice(l.commonSaveFailed);
          },
        ),
      ],
    );
  }
}

class _Offer extends ConsumerWidget {
  const _Offer();

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final state = ref.watch(prismUpdateProvider);
    final controller = ref.read(prismUpdateProvider.notifier);
    final release = state.release;
    if (release == null) return const SizedBox.shrink();
    final l = context.l10n;
    final status = switch (state.step) {
      PrismUpdateStep.downloading => l.updateTileDownloadingPercent((state.progress * 100).floor()),
      PrismUpdateStep.opening || PrismUpdateStep.verifying => l.updateVerifyingPackage,
      PrismUpdateStep.ready => l.updateReadyToInstall,
      PrismUpdateStep.permission => l.prismUpdatePermission,
      PrismUpdateStep.invalid => l.updateChecksumFailed,
      PrismUpdateStep.failed => l.prismUpdateDownloadFailed,
      PrismUpdateStep.unavailable => l.updateSystemInstallerFailed,
      PrismUpdateStep.settingsFailed => l.updateSettingsOpenFailedMessage,
      _ => null,
    };
    final size = release.size < 1024 * 1024
        ? '${release.size} B'
        : '${(release.size / (1024 * 1024)).toStringAsFixed(1)} MiB';
    final permission = state.step == PrismUpdateStep.permission;
    return AlertDialog(
      scrollable: true,
      title: Text(state.verified ? l.updatePackageDownloaded : l.updateNewVersionFound),
      content: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        mainAxisSize: MainAxisSize.min,
        children: [
          Text(
            'Prism Dock ${release.version.name} (${release.version.build}) · $size',
            style: Theme.of(context).textTheme.titleSmall,
          ),
          const SizedBox(height: 12),
          Text(release.notes),
          if (status != null) ...[const SizedBox(height: 16), Text(status)],
          if (state.busy) ...[
            const SizedBox(height: 8),
            LinearProgressIndicator(value: state.step == PrismUpdateStep.downloading ? state.progress : null),
          ],
        ],
      ),
      actions: [
        TextButton(onPressed: () => Navigator.pop(context), child: Text(l.commonLater)),
        if (!state.busy)
          FilledButton(
            onPressed: permission
                ? controller.settings
                : state.verified
                ? controller.install
                : controller.download,
            child: Text(
              permission
                  ? l.prismUpdateSettings
                  : state.verified
                  ? l.commonInstall
                  : l.prismUpdateDownload,
            ),
          ),
      ],
    );
  }
}
