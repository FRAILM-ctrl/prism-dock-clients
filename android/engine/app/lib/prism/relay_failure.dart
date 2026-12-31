import 'dart:convert';

const _reasons = [
  '账户余额或线路额度不足，请检查网站额度',
  '该模型或计费分组暂无可用线路，请刷新模型或切换分组',
  '上下文超过模型上限，请缩短输入或新建对话',
  '网站拒绝了请求参数',
  '账号线路认证失败，请刷新网站模型',
  '网站拒绝访问，请核对模型和分组权限',
  '网站找不到该接口或模型，请刷新网站模型',
  '网站等待上游回复超时',
  '请求过大，请减少附件或缩短对话',
  '网站限流，请稍后再发',
  '网站或上游服务暂不可用',
  '网站未接受请求',
];
// Never expose server-provided free text, credentials or request bodies.
String siteRejection(int status, List<int> bytes) {
  String reason = '';
  if (bytes.isNotEmpty) {
    try {
      final root = jsonDecode(utf8.decode(bytes));
      if (root is Map) {
        final error = root['error'] is Map ? root['error'] as Map : root;
        reason = [error['code'], error['type'], error['message']].whereType<String>().join(' ').toLowerCase();
      }
    } on FormatException {
      /* Non-JSON gateway response. */
    }
  }
  bool has(String pattern) => RegExp(pattern).hasMatch(reason);
  final index = switch (status) {
    _ when has('insufficient_quota|insufficient.balance|余额不足|额度不足|quota.exceeded|预扣费') => 0,
    _
        when has(
          'no.available.channel|channel.not.found|无可用渠道|暂无可用渠道|model_not_found|model.not.found|model_not_available',
        ) =>
      1,
    _ when has('context_length_exceeded|maximum context length|context.window|上下文超限') => 2,
    402 => 0,
    400 || 422 => 3,
    401 => 4,
    403 => 5,
    404 => 6,
    408 || 504 => 7,
    413 => 8,
    429 => 9,
    >= 500 => 10,
    _ => 11,
  };
  return 'HTTP $status · ${_reasons[index]}';
}

final _ticket = RegExp(r'\[PD:([A-Za-z0-9_-]{16})\]');
String? retryTicket(String? message) => message == null ? null : _ticket.firstMatch(message)?.group(1);
String visibleFailure(String message) => message.replaceAll(_ticket, '').trim();
const relayHeaderTimeout = '等待网站开始回复超时，请先核对请求记录再重试';
const relayStreamTimeout = '网站回复中断，请先核对请求记录再重试';
String? shortFailure(String? code, String? message) {
  final text = message ?? '';
  // The local non-retryable 422 is not an upstream HTTP status.
  if (text.contains(relayHeaderTimeout)) return relayHeaderTimeout;
  if (text.contains(relayStreamTimeout)) return relayStreamTimeout;
  final status =
      RegExp(r'\bHTTP[ _](\d{3})\b', caseSensitive: false).firstMatch(text) ??
      RegExp(r'^HTTP_(\d{3})$').firstMatch(code ?? '');
  if (status != null) {
    final http = status.group(1)!;
    for (final label in _reasons) {
      if (text.contains('HTTP $http · $label')) return 'HTTP $http · $label';
    }
    return siteRejection(int.parse(http), const []);
  }
  if (text.contains('ECONNREFUSED') && text.contains('127.0.0.1')) return '本机转接未连接，请在账号页刷新网站模型';
  if (text.contains('模型与线路不匹配') || text.contains('当前密钥未授权该完整模型')) return '模型与线路不匹配，请刷新网站模型';
  return null;
}
