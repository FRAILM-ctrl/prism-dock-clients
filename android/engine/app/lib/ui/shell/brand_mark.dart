import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';

import '../../state/app_info.dart';
import '../theme/theme.dart';

/// Website mark: independent-site/ui/art/mark.svg, in its original 48-unit grid.
class BrandMark extends StatelessWidget {
  const BrandMark({super.key, this.size = 28, this.color, this.tile = false});
  final double size;
  final Color? color;
  final bool tile;
  static const aspect = 1.0;
  static const visualCentre = Offset(0.5, 0.5);
  static Offset opticalShift(double size) => Offset.zero;
  static const paper = Color(0xfff4efdf);
  static const ink = Color(0xff201f1b);
  static final _shape = Path()
    ..moveTo(5, 37)
    ..lineTo(17, 9)
    ..lineTo(26, 9)
    ..lineTo(14, 37)
    ..close()
    ..moveTo(17, 37)
    ..lineTo(29, 9)
    ..lineTo(39, 9)
    ..lineTo(27, 37)
    ..close()
    ..moveTo(31, 37)
    ..lineTo(39, 19)
    ..lineTo(43, 37)
    ..close();

  static void draw(Canvas canvas, Rect bounds, {Color? tint}) {
    canvas.save();
    canvas.translate(bounds.left, bounds.top);
    canvas.scale(bounds.width / 48, bounds.height / 48);
    if (tint == null) {
      canvas.drawRRect(
        RRect.fromRectAndRadius(const Rect.fromLTWH(0, 0, 48, 48), const Radius.circular(7)),
        Paint()..color = paper,
      );
    }
    canvas.drawPath(_shape, Paint()..color = tint ?? ink);
    canvas.restore();
  }

  @override
  Widget build(BuildContext context) => Semantics(
    label: AppInfo.wordmark,
    image: true,
    child: CustomPaint(
      size: Size.square(size),
      painter: _BrandPainter(tile ? null : color ?? (Theme.of(context).brightness == Brightness.dark ? paper : ink)),
    ),
  );
}

class _BrandPainter extends CustomPainter {
  const _BrandPainter(this.tint);
  final Color? tint;
  @override
  void paint(Canvas canvas, Size size) => BrandMark.draw(canvas, Offset.zero & size, tint: tint);
  @override
  bool shouldRepaint(_BrandPainter old) => old.tint != tint;
}

/// The glyph and a wordmark on one line.
///
/// Everything follows the word's size (0.95 × [height] by default, times the app's
/// text scale):
/// - the glyph is [glyphScale] × the word's size tall;
/// - its visual centre ([BrandMark.visualCentre]) sits on the centre of the word's
///   main band: the x-height for a lowercase word (「dsh-go」), the cap height for
///   capitals (「DSH」);
/// - [gapScale] × the word's size separates the glyph's ink from the word.
class BrandLockup extends StatelessWidget {
  const BrandLockup({
    super.key,
    this.height = 20,
    this.fontSize,
    this.label = AppInfo.wordmark,
    this.color,
    this.glyphColor,
    this.word,
  });

  /// The lockup's size; the word is set at 0.95 × this unless [fontSize] is given.
  final double height;

  /// The word's size, overriding the one derived from [height].
  final double? fontSize;

  final String label;

  /// The word's colour (default: onSurface).
  final Color? color;

  /// A flat glyph tint instead of the colour glyph.
  final Color? glyphColor;

  /// Drawn in place of [label] at the word's size (the drawer's online count);
  /// the glyph still centres on [label]'s band.
  final Widget? word;

  /// Glyph height / word size.
  static const glyphScale = 1.25;

  /// Gap between the glyph and the word / word size.
  static const gapScale = 0.36;

  /// x-height and cap height of the system sans, in ems (Roboto: 1082 and 1456 of
  /// 2048 units).
  static const xHeight = 0.528;
  static const capHeight = 0.711;

  /// Height above the baseline of the line the glyph centres on, for [label] set at
  /// [size].
  static double centreRise(String label, double size) =>
      (label.contains(RegExp('[a-z]')) ? xHeight : capHeight) * size / 2;

  /// Where the word starts, from the lockup's left edge, for a word drawn at [size]
  /// (after text scaling): glyph width + gap.
  static double wordInset(double size) => size * glyphScale * BrandMark.aspect + size * gapScale;

  double get _size => fontSize ?? height * 0.95;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    // The word's drawn size: the glyph and the gap scale with the text.
    final drawn = MediaQuery.textScalerOf(context).scale(_size);
    final glyph = drawn * glyphScale;
    return Row(
      mainAxisSize: MainAxisSize.min,
      crossAxisAlignment: CrossAxisAlignment.baseline,
      textBaseline: TextBaseline.alphabetic,
      children: [
        _GlyphBaseline(
          // A baseline this far below the glyph's top puts its visual centre on the
          // word's x-height (or cap-height) centre when the row aligns baselines.
          baseline: glyph * BrandMark.visualCentre.dy + centreRise(label, drawn),
          child: BrandMark(size: glyph, color: glyphColor),
        ),
        SizedBox(width: drawn * gapScale),
        word ??
            Text(
              label,
              style: AppType.wordmark(size: _size, color: color ?? scheme.onSurface),
            ),
      ],
    );
  }
}

/// Reports [baseline] as its child's alphabetic baseline.
class _GlyphBaseline extends SingleChildRenderObjectWidget {
  const _GlyphBaseline({required this.baseline, required super.child});

  final double baseline;

  @override
  RenderObject createRenderObject(BuildContext context) => _RenderGlyphBaseline(baseline);

  @override
  void updateRenderObject(BuildContext context, _RenderGlyphBaseline renderObject) {
    renderObject.baseline = baseline;
  }
}

class _RenderGlyphBaseline extends RenderProxyBox {
  _RenderGlyphBaseline(this._baseline);

  double _baseline;

  set baseline(double value) {
    if (value == _baseline) return;
    _baseline = value;
    markNeedsLayout();
  }

  @override
  double? computeDistanceToActualBaseline(TextBaseline baseline) => _baseline;

  @override
  double? computeDryBaseline(BoxConstraints constraints, TextBaseline baseline) => _baseline;
}
