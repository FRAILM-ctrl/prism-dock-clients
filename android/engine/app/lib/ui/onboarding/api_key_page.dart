import 'package:flutter/material.dart';

import '../../l10n/l10n.dart';
import '../account/account_page.dart';
import 'connect_page.dart';

/// Removes whitespace a copy/paste may have picked up; keys never contain spaces.
String normalizeApiKey(String raw) => raw.replaceAll(RegExp(r'\s'), '');

/// Light, non-blocking checks: DeepSeek keys start with `sk-`, but other
/// OpenAI-compatible keys are allowed through with a warning.
String? apiKeyWarning(String key) {
  if (key.isEmpty) return null;
  if (!key.startsWith('sk-')) return appL10n.shellApiKeyPrefixWarning;
  if (key.length < 20) return appL10n.shellApiKeyIncompleteWarning;
  return null;
}

/// Short masked form for display: `sk-…a3f9`.
String maskApiKey(String key) {
  final k = key.trim();
  if (k.isEmpty) return '';
  if (k.length <= 8) return '••••';
  final head = k.startsWith('sk-') ? 'sk-' : k.substring(0, 2);
  return '$head…${k.substring(k.length - 4)}';
}

/// Legacy entry point used by model pickers. All now use website authentication.
class ApiKeyPage extends StatelessWidget {
  const ApiKeyPage({super.key, this.onDone, this.onboarding = true, this.onBack});
  final VoidCallback? onDone, onBack;
  final bool onboarding;
  @override
  Widget build(BuildContext context) =>
      onboarding && onDone != null ? ConnectPage(onDone: onDone!) : const AccountPage();
}
