import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../l10n/l10n.dart';
import '../../state/prism_activity.dart';
import '../common/app_dialog.dart';
import '../common/brief_notice.dart';
import '../settings/settings_widgets.dart';

class PrismActivityHost extends ConsumerStatefulWidget {
  const PrismActivityHost({super.key, required this.child});
  final Widget child;

  @override
  ConsumerState<PrismActivityHost> createState() => _PrismActivityHostState();
}

class _PrismActivityHostState extends ConsumerState<PrismActivityHost> {
  late final PrismActivity _activity;
  late final AppLifecycleListener _lifecycle;

  @override
  void initState() {
    super.initState();
    _activity = ref.read(prismActivityProvider.notifier);
    _lifecycle = AppLifecycleListener(onStateChange: _visibility);
    _visibility(WidgetsBinding.instance.lifecycleState);
  }

  void _visibility(AppLifecycleState? state) {
    _activity.foreground(state == AppLifecycleState.resumed);
  }

  @override
  void dispose() {
    _lifecycle.dispose();
    _activity.foreground(false);
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => widget.child;
}

class PrismActivityTile extends ConsumerWidget {
  const PrismActivityTile({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l = context.l10n;
    return SettingsSwitchTile(
      title: l.prismActivityTitle,
      subtitle: l.prismActivityHint,
      value: ref.watch(prismActivityProvider),
      onChanged: (enabled) async {
        if (enabled) {
          final allow = await showAppDialog<bool>(
            context: context,
            builder: (context) => AlertDialog(
              scrollable: true,
              title: Text(l.prismActivityTitle),
              content: Text(l.prismActivityDetails),
              actions: [
                TextButton(onPressed: () => Navigator.pop(context, false), child: Text(l.commonCancel)),
                FilledButton(onPressed: () => Navigator.pop(context, true), child: Text(l.commonEnable)),
              ],
            ),
          );
          if (!context.mounted || allow != true) return;
        }
        final saved = await ref.read(prismActivityProvider.notifier).setEnabled(enabled);
        if (!saved && context.mounted) ScaffoldMessenger.maybeOf(context)?.showBriefNotice(l.commonSaveFailed);
      },
    );
  }
}
