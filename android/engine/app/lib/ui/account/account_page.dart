import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../l10n/l10n.dart';
import '../../prism/controller.dart';
import '../../prism/bridge.dart';
import '../onboarding/onboarding_scaffold.dart';
import '../shell/brand_mark.dart';

class AccountPage extends StatelessWidget {
  const AccountPage({super.key});
  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: Text(context.l10n.hubSettingsAccount)),
    body: const SafeArea(
      child: Center(
        child: SingleChildScrollView(padding: EdgeInsets.all(24), child: ConstrainedBoxBody()),
      ),
    ),
  );
}

class ConstrainedBoxBody extends StatelessWidget {
  const ConstrainedBoxBody({super.key});
  @override
  Widget build(BuildContext context) =>
      ConstrainedBox(constraints: const BoxConstraints(maxWidth: 440), child: const PrismForm());
}

class PrismForm extends ConsumerStatefulWidget {
  const PrismForm({super.key, this.onDone, this.onOther});
  final VoidCallback? onDone, onOther;
  @override
  ConsumerState<PrismForm> createState() => _PrismFormState();
}

class _PrismFormState extends ConsumerState<PrismForm> {
  final _user = TextEditingController(),
      _password = TextEditingController(),
      _next = TextEditingController(),
      _repeat = TextEditingController();
  bool _key = false, _changing = false, _show = false;
  @override
  void dispose() {
    for (final c in [_user, _password, _next, _repeat]) {
      c.dispose();
    }
    super.dispose();
  }

  void _reset() {
    _password.clear();
    _next.clear();
    _repeat.clear();
    _show = false;
  }

  Future<String?> _code() async {
    if (!mounted) return null;
    var code = '';
    return showDialog<String>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Prism Dock · 两步验证'),
        content: TextField(
          autofocus: true,
          keyboardType: TextInputType.number,
          autocorrect: false,
          enableSuggestions: false,
          decoration: const InputDecoration(labelText: '动态验证码'),
          onChanged: (value) => code = value,
          onSubmitted: (value) => Navigator.pop(ctx, value),
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx), child: const Text('取消')),
          FilledButton(onPressed: () => Navigator.pop(ctx, code), child: const Text('验证')),
        ],
      ),
    );
  }

  Future<void> _submit() async {
    FocusScope.of(context).unfocus();
    final ctl = ref.read(prismProvider.notifier);
    final success = await ctl.login(_user.text, _password.text, _code, key: _key);
    if (!mounted) return;
    setState(_reset);
    if (success) widget.onDone?.call();
  }

  @override
  Widget build(BuildContext context) {
    final s = ref.watch(prismProvider), ctl = ref.read(prismProvider.notifier);
    final l = context.l10n, theme = Theme.of(context);
    final en = Localizations.localeOf(context).languageCode == 'en';
    String t(String zh, String english) => en ? english : zh;
    Widget field(TextEditingController c, String label, {bool secret = true, bool last = false}) => Padding(
      padding: const EdgeInsets.only(top: 14),
      child: TextField(
        controller: c,
        enabled: !s.busy,
        autocorrect: false,
        enableSuggestions: false,
        obscureText: secret && !_show,
        keyboardType: secret ? TextInputType.visiblePassword : TextInputType.text,
        textInputAction: last ? TextInputAction.done : TextInputAction.next,
        onSubmitted: last && !s.connected ? (_) => _submit() : null,
        decoration: InputDecoration(
          labelText: label,
          border: OutlineInputBorder(borderRadius: BorderRadius.circular(16)),
          suffixIcon: secret && c == _password
              ? IconButton(
                  tooltip: _show ? t('隐藏', 'Hide') : l.shellShow,
                  onPressed: () => setState(() => _show = !_show),
                  icon: Icon(_show ? Icons.visibility_off_outlined : Icons.visibility_outlined),
                )
              : null,
        ),
      ),
    );
    final items = <Widget>[
      const Center(child: BrandMark(size: 54, tile: true)),
      const SizedBox(height: 16),
      Text(
        s.name ?? l.shellConnectDeepSeek,
        textAlign: TextAlign.center,
        style: theme.textTheme.headlineSmall?.copyWith(fontWeight: FontWeight.w600),
      ),
      const SizedBox(height: 6),
      Text(
        prismOrigin.host,
        textAlign: TextAlign.center,
        style: theme.textTheme.bodyMedium?.copyWith(color: theme.colorScheme.onSurfaceVariant),
      ),
      const SizedBox(height: 14),
      if (!s.connected) ...[
        if (!_key) field(_user, t('网站账号', 'Website username'), secret: false),
        field(_password, _key ? 'Prism Dock API Key' : t('密码', 'Password'), last: true),
      ] else ...[
        if (s.message == null) Text(s.subtitle, textAlign: TextAlign.center),
        if (ctl.localRelay case final relay?)
          Padding(
            padding: const EdgeInsets.only(top: 8),
            child: ValueListenableBuilder<String>(
              valueListenable: relay.progress,
              builder: (context, value, _) => Text('最近请求：$value', textAlign: TextAlign.center),
            ),
          ),
        if (_changing) ...[field(_password, '当前密码'), field(_next, '新密码'), field(_repeat, '确认新密码', last: true)],
      ],
      if (s.message case final String message)
        Padding(
          padding: const EdgeInsets.only(top: 12),
          child: Text(
            message,
            textAlign: TextAlign.center,
            style: TextStyle(color: theme.colorScheme.error),
          ),
        ),
      const SizedBox(height: 22),
      if (s.busy)
        const Center(child: CircularProgressIndicator.adaptive())
      else if (!s.connected) ...[
        FilledButton(
          onPressed: _submit,
          child: Text(_key ? t('连接网站密钥', 'Connect with API key') : l.shellSignInDeepSeek),
        ),
        TextButton(
          onPressed: () => setState(() {
            _reset();
            _key = !_key;
          }),
          child: Text(_key ? l.shellSignInDeepSeek : l.shellUseApiKey),
        ),
        Text(
          t(
            '登录后自动连接账号线路。若账号尚无密钥，将自动创建手机专用密钥，按网站权限和额度计费。',
            'Use your Prism Dock credentials. Website permissions and usage limits apply.',
          ),
          style: theme.textTheme.bodySmall,
          textAlign: TextAlign.center,
        ),
        if (widget.onDone != null) ...[
          const SizedBox(height: 14),
          Wrap(
            alignment: WrapAlignment.center,
            children: [
              TextButton(onPressed: widget.onOther, child: Text(l.shellOtherProviders)),
              TextButton(onPressed: widget.onDone, child: Text(l.shellSetUpLater)),
            ],
          ),
        ],
      ] else if (_changing) ...[
        FilledButton(
          onPressed: () async {
            await ctl.changePassword(_password.text, _next.text, _repeat.text, _code);
            if (mounted) {
              setState(() {
                _reset();
                _changing = false;
              });
            }
          },
          child: const Text('保存新密码'),
        ),
        TextButton(
          onPressed: () => setState(() {
            _reset();
            _changing = false;
          }),
          child: const Text('取消'),
        ),
      ] else ...[
        if (widget.onDone != null) FilledButton(onPressed: widget.onDone, child: Text(t('继续', 'Continue'))),
        if (s.account && ctl.accountRouted) Text('已自动连接账号线路 · ${ctl.aliasCount} 个分组别名', textAlign: TextAlign.center),
        OutlinedButton(onPressed: ctl.refresh, child: Text(t('刷新网站模型', 'Refresh website models'))),
        if (s.account)
          TextButton(onPressed: () => setState(() => _changing = true), child: Text(t('修改密码', 'Change password'))),
        TextButton(
          onPressed: () async {
            setState(() {
              _reset();
              _user.clear();
              _key = false;
            });
            await ctl.logout();
          },
          child: Text(t('退出登录', 'Sign out')),
        ),
      ],
    ];
    if (widget.onDone != null) return OnboardingScaffold(children: [const Spacer(), ...items, const Spacer()]);
    return Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: items);
  }
}
