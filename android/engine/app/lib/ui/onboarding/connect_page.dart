import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../state/onboarding_state.dart';
import '../account/account_page.dart';
import '../providers/provider_form_page.dart';

class ConnectPage extends ConsumerWidget {
  const ConnectPage({super.key, required this.onDone});
  final VoidCallback onDone;
  @override
  Widget build(BuildContext context, WidgetRef ref) {
    Future<void> done() async {
      await ref.read(onboardingPrefsProvider.notifier).setKeySkipped(true);
      if (context.mounted) onDone();
    }

    return PrismForm(
      onDone: done,
      onOther: () async {
        final id = await Navigator.of(context)
            .push<String>(MaterialPageRoute(builder: (_) => const ProviderFormPage()));
        if (id != null && context.mounted) await done();
      },
    );
  }
}
