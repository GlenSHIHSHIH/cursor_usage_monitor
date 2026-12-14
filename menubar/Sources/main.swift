import Cocoa
import Darwin
import WebKit

private struct StartupPayload: Decodable, Sendable {
    let port: Int
    let token: String
    let status: String?
}

private struct HudModelBarPayload: Decodable, Sendable, Equatable {
    let name: String
    let tokensText: String
    let costText: String?
    let share: Double
    let family: String
}

private struct HudMetricPayload: Decodable, Sendable, Equatable {
    let label: String
    let percent: Double?
    let level: String
    let pacingPercent: Double?
    let resetText: String?
}

private struct HudSummaryPayload: Decodable, Sendable, Equatable {
    let plan: String?
    let spendText: String?
    let metrics: [HudMetricPayload]
    let planBadge: String?
    let syncedText: String?
    let staleText: String?
    let spendLabel: String?
    let spendSubtext: String?
    let extraTags: [String]?
    let modelsTitle: String?
    let models: [HudModelBarPayload]?
}

private struct StatusPayload: Decodable, Sendable {
    let title: String
    let level: String
    let language: String?
    let tooltip: String?
    let hud: HudSummaryPayload?
}

private enum FloatingHudStyle: String, CaseIterable, Sendable {
    case bars
    case rings
    case card
    case text

    static let storageKey = "floatingHudStyle"

    static var current: FloatingHudStyle {
        let raw = UserDefaults.standard.string(forKey: storageKey) ?? ""
        return FloatingHudStyle(rawValue: raw) ?? .bars
    }

    func persist() {
        UserDefaults.standard.set(rawValue, forKey: Self.storageKey)
    }
}

private struct MenuCopy {
    let openDashboard: String
    let refreshNow: String
    let toggleFloatingHud: String
    let resetFloatingHud: String
    let quitApp: String
    let hudStyleMenu: String
    let hudStyleBars: String
    let hudStyleRings: String
    let hudStyleCard: String
    let hudStyleText: String

    func hudStyleTitle(for style: FloatingHudStyle) -> String {
        switch style {
        case .bars: return hudStyleBars
        case .rings: return hudStyleRings
        case .card: return hudStyleCard
        case .text: return hudStyleText
        }
    }
}

private final class DashboardWebViewController: NSViewController {
    let webView: WKWebView

    init() {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        self.webView = WKWebView(frame: NSRect(x: 0, y: 0, width: 500, height: 720), configuration: config)
        super.init(nibName: nil, bundle: nil)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    override func loadView() {
        let container = NSView(frame: NSRect(x: 0, y: 0, width: 500, height: 720))
        container.wantsLayer = true
        container.layer?.backgroundColor = NSColor(srgbRed: 0.094, green: 0.094, blue: 0.106, alpha: 1.0).cgColor

        webView.translatesAutoresizingMaskIntoConstraints = false
        webView.setValue(false, forKey: "drawsBackground")
        container.addSubview(webView)

        NSLayoutConstraint.activate([
            webView.leadingAnchor.constraint(equalTo: container.leadingAnchor),
            webView.trailingAnchor.constraint(equalTo: container.trailingAnchor),
            webView.topAnchor.constraint(equalTo: container.topAnchor),
            webView.bottomAnchor.constraint(equalTo: container.bottomAnchor),
        ])

        self.view = container
    }

    func loadDashboard(port: Int, token: String) {
        var components = URLComponents()
        components.scheme = "http"
        components.host = "127.0.0.1"
        components.port = port
        components.path = "/"
        components.queryItems = [URLQueryItem(name: "token", value: token)]
        guard let url = components.url else { return }
        webView.load(URLRequest(url: url))
    }
}

private enum HUDPalette {
    static let text = NSColor(srgbRed: 229.0 / 255.0, green: 231.0 / 255.0, blue: 235.0 / 255.0, alpha: 1)
    static let pillFill = NSColor(srgbRed: 29.0 / 255.0, green: 30.0 / 255.0, blue: 34.0 / 255.0, alpha: 0.94)
    static let pillBorder = NSColor(srgbRed: 1, green: 1, blue: 1, alpha: 0.14)
    static let cardFill = NSColor(srgbRed: 0.13, green: 0.13, blue: 0.15, alpha: 0.97)
    static let cardBorder = NSColor(white: 1.0, alpha: 0.16)
    static let label = NSColor(srgbRed: 203.0 / 255.0, green: 213.0 / 255.0, blue: 225.0 / 255.0, alpha: 1)
    static let plan = NSColor(srgbRed: 226.0 / 255.0, green: 232.0 / 255.0, blue: 240.0 / 255.0, alpha: 1)
    static let spend = NSColor(srgbRed: 248.0 / 255.0, green: 250.0 / 255.0, blue: 252.0 / 255.0, alpha: 1)
    static let normal = NSColor(srgbRed: 74.0 / 255.0, green: 222.0 / 255.0, blue: 128.0 / 255.0, alpha: 1)
    static let warning = NSColor(srgbRed: 251.0 / 255.0, green: 146.0 / 255.0, blue: 60.0 / 255.0, alpha: 1)
    static let danger = NSColor(srgbRed: 248.0 / 255.0, green: 113.0 / 255.0, blue: 113.0 / 255.0, alpha: 1)
    static let track = NSColor(srgbRed: 1, green: 1, blue: 1, alpha: 0.12)
    static let ringTrack = NSColor(srgbRed: 1, green: 1, blue: 1, alpha: 0.14)
    static let hairline = NSColor(srgbRed: 1, green: 1, blue: 1, alpha: 0.10)
    static let separator = NSColor(srgbRed: 148.0 / 255.0, green: 163.0 / 255.0, blue: 184.0 / 255.0, alpha: 1)

    static func levelColor(_ level: String) -> NSColor {
        switch level {
        case "danger":
            return danger
        case "warning":
            return warning
        default:
            return normal
        }
    }
}

@MainActor
private enum FloatingHudRenderer {
    struct DrawMetric {
        let label: String
        let percentText: String
        let fraction: CGFloat
        let color: NSColor
    }

    static let barsLabelFont = NSFont.systemFont(ofSize: 10.5, weight: .medium)
    static let barsPercentFont = NSFont.monospacedDigitSystemFont(ofSize: 11.5, weight: .bold)
    static let ringLabelFont = NSFont.systemFont(ofSize: 11, weight: .medium)
    static let ringPercentFont = NSFont.monospacedDigitSystemFont(ofSize: 11.5, weight: .bold)
    static let ringInnerFont = NSFont.monospacedDigitSystemFont(ofSize: 7.5, weight: .bold)
    static let cardLabelFont = NSFont.systemFont(ofSize: 11, weight: .medium)
    static let cardPercentFont = NSFont.monospacedDigitSystemFont(ofSize: 11, weight: .bold)
    static let cardPlanFont = NSFont.systemFont(ofSize: 11, weight: .semibold)
    static let cardSpendFont = NSFont.monospacedDigitSystemFont(ofSize: 11, weight: .semibold)
    static let textFont = NSFont.systemFont(ofSize: 12, weight: .medium)
    static let textPercentFont = NSFont.monospacedDigitSystemFont(ofSize: 12, weight: .bold)
    static let fallbackFont = NSFont.monospacedDigitSystemFont(ofSize: 12, weight: .medium)

    static func fittedSize(title: String, hud: HudSummaryPayload?, style: FloatingHudStyle) -> NSSize {
        guard let hud, !hud.metrics.isEmpty else { return fallbackSize(title) }
        let metrics = drawMetrics(hud)
        switch style {
        case .bars: return barsSize(metrics)
        case .rings: return ringsSize(metrics)
        case .card: return cardSize(metrics, hud: hud)
        case .text: return textPillSize(metrics)
        }
    }

    static func draw(title: String, level: String, hud: HudSummaryPayload?, style: FloatingHudStyle, in bounds: NSRect) {
        guard let hud, !hud.metrics.isEmpty else {
            drawFallback(title: title, level: level, in: bounds)
            return
        }
        let metrics = drawMetrics(hud)
        switch style {
        case .bars:
            drawCapsule(bounds, radius: 10)
            withClip(bounds, radius: 10) { drawBars(metrics, in: bounds) }
        case .rings:
            drawCapsule(bounds, radius: 11)
            withClip(bounds, radius: 11) { drawRings(metrics, in: bounds) }
        case .card:
            drawCapsule(bounds, radius: 11)
            withClip(bounds, radius: 11) { drawCard(metrics, hud: hud, in: bounds) }
        case .text:
            drawCapsule(bounds, radius: 8)
            withClip(bounds, radius: 8) { drawTextPill(metrics, level: level, in: bounds) }
        }
    }

    private static func drawMetrics(_ hud: HudSummaryPayload) -> [DrawMetric] {
        hud.metrics.map { metric in
            let presented = present(metric.percent, grok: metric.label == "Grok Bot")
            return DrawMetric(
                label: metric.label,
                percentText: presented.text,
                fraction: presented.fraction,
                color: HUDPalette.levelColor(metric.level)
            )
        }
    }

    private static func present(_ percent: Double?, grok: Bool) -> (text: String, fraction: CGFloat) {
        guard let percent, percent.isFinite else { return ("—", 0) }
        let shown: Int
        if percent <= 0 {
            shown = 0
        } else if percent >= 100 {
            shown = 100
        } else if grok {
            shown = Int(percent.rounded(.up))
        } else {
            shown = Int(percent.rounded(.toNearestOrAwayFromZero))
        }
        return (String(shown) + "%", min(1, max(0, CGFloat(shown) / 100)))
    }

    private static func textWidth(_ text: String, font: NSFont) -> CGFloat {
        ceil((text as NSString).size(withAttributes: [.font: font]).width) + 1
    }

    private static func rectFromTop(_ bounds: NSRect, x: CGFloat, top: CGFloat, width: CGFloat, height: CGFloat) -> NSRect {
        NSRect(x: bounds.minX + x, y: bounds.maxY - top - height, width: width, height: height)
    }

    private static func drawText(
        _ text: String,
        in rect: NSRect,
        font: NSFont,
        color: NSColor,
        alignment: NSTextAlignment = .left,
        truncate: Bool = true
    ) {
        guard rect.width > 1, rect.height > 1, !text.isEmpty else { return }
        let paragraph = NSMutableParagraphStyle()
        paragraph.alignment = alignment
        paragraph.lineBreakMode = truncate ? .byTruncatingTail : .byClipping
        let attributes: [NSAttributedString.Key: Any] = [
            .font: font,
            .foregroundColor: color,
            .paragraphStyle: paragraph,
        ]
        let measured = (text as NSString).size(withAttributes: [.font: font]).height
        let height = min(rect.height, ceil(measured))
        let target = NSRect(x: rect.minX, y: rect.minY + (rect.height - height) / 2, width: rect.width, height: height)
        (text as NSString).draw(with: target, options: [.usesLineFragmentOrigin, .usesFontLeading], attributes: attributes)
    }

    private static func drawCapsule(_ bounds: NSRect, radius: CGFloat) {
        let inset = bounds.insetBy(dx: 0.5, dy: 0.5)
        let path = NSBezierPath(roundedRect: inset, xRadius: radius, yRadius: radius)
        HUDPalette.pillFill.setFill()
        path.fill()
        HUDPalette.pillBorder.setStroke()
        path.lineWidth = 1
        path.stroke()
    }

    private static func withClip(_ bounds: NSRect, radius: CGFloat, _ body: () -> Void) {
        NSGraphicsContext.saveGraphicsState()
        let clipRadius = max(0, radius - 1)
        NSBezierPath(
            roundedRect: bounds.insetBy(dx: 1, dy: 1),
            xRadius: clipRadius,
            yRadius: clipRadius
        ).addClip()
        body()
        NSGraphicsContext.restoreGraphicsState()
    }

    private static func drawBar(in rect: NSRect, fraction: CGFloat, color: NSColor) {
        guard rect.width > 1, rect.height > 0 else { return }
        let radius = rect.height / 2
        let track = NSBezierPath(roundedRect: rect, xRadius: radius, yRadius: radius)
        HUDPalette.track.setFill()
        track.fill()
        let clamped = min(1, max(0, fraction))
        guard clamped > 0 else { return }
        var fillRect = rect
        fillRect.size.width = min(rect.width, max(rect.height, rect.width * clamped))
        let fillRadius = fillRect.height / 2
        let fill = NSBezierPath(roundedRect: fillRect, xRadius: fillRadius, yRadius: fillRadius)
        color.setFill()
        fill.fill()
    }

    private static func drawRing(center: CGPoint, fraction: CGFloat, color: NSColor) {
        guard let ctx = NSGraphicsContext.current?.cgContext else { return }
        let lineWidth: CGFloat = 2.8
        let radius = (24 - lineWidth) / 2
        ctx.saveGState()
        ctx.setShouldAntialias(true)
        ctx.setLineWidth(lineWidth)
        ctx.setLineCap(.round)
        ctx.setStrokeColor(HUDPalette.ringTrack.cgColor)
        ctx.addArc(center: center, radius: radius, startAngle: 0, endAngle: 2 * .pi, clockwise: false)
        ctx.strokePath()
        let clamped = min(1, max(0, fraction))
        if clamped > 0.001 {
            ctx.setStrokeColor(color.cgColor)
            if clamped >= 0.999 {
                ctx.addArc(center: center, radius: radius, startAngle: 0, endAngle: 2 * .pi, clockwise: false)
            } else {
                // Non-flipped view, +y is up: pi/2 is 12 o'clock and clockwise fills the gauge.
                let start = CGFloat.pi / 2
                let end = start - (2 * .pi * clamped)
                ctx.addArc(center: center, radius: radius, startAngle: start, endAngle: end, clockwise: true)
            }
            ctx.strokePath()
        }
        ctx.restoreGState()
    }

    private static func barsColumnWidth(_ metric: DrawMetric) -> CGFloat {
        let labelW = textWidth(metric.label, font: barsLabelFont)
        let percentW = textWidth(metric.percentText, font: barsPercentFont)
        return max(86, labelW + 8 + percentW)
    }

    private static func barsSize(_ metrics: [DrawMetric]) -> NSSize {
        let pad: CGFloat = 12
        let gutter: CGFloat = 12
        var width = pad * 2
        for (index, metric) in metrics.enumerated() {
            width += barsColumnWidth(metric)
            if index < metrics.count - 1 { width += gutter }
        }
        return NSSize(width: width, height: 40)
    }

    private static func drawBars(_ metrics: [DrawMetric], in bounds: NSRect) {
        let pad: CGFloat = 12
        let gutter: CGFloat = 12
        let textTop: CGFloat = 8.75
        let textH: CGFloat = 15
        let barTop: CGFloat = 27.75
        let barH: CGFloat = 3.5
        var x = pad
        for (index, metric) in metrics.enumerated() {
            let colW = barsColumnWidth(metric)
            let percentW = textWidth(metric.percentText, font: barsPercentFont)
            drawText(
                metric.label,
                in: rectFromTop(bounds, x: x, top: textTop, width: max(0, colW - percentW - 8), height: textH),
                font: barsLabelFont,
                color: HUDPalette.label
            )
            drawText(
                metric.percentText,
                in: rectFromTop(bounds, x: x + colW - percentW, top: textTop, width: percentW, height: textH),
                font: barsPercentFont,
                color: metric.color,
                truncate: false
            )
            drawBar(
                in: rectFromTop(bounds, x: x, top: barTop, width: colW, height: barH),
                fraction: metric.fraction,
                color: metric.color
            )
            x += colW
            if index < metrics.count - 1 {
                let hairX = bounds.minX + x + (gutter / 2) - 0.5
                let hair = NSRect(x: hairX, y: bounds.minY + bounds.height * 0.22, width: 1, height: bounds.height * 0.56)
                HUDPalette.hairline.setFill()
                hair.fill()
                x += gutter
            }
        }
    }

    private static func ringsTextWidth(_ metric: DrawMetric) -> CGFloat {
        max(
            textWidth(metric.label, font: ringLabelFont),
            textWidth(metric.percentText, font: ringPercentFont)
        )
    }

    private static func ringsSize(_ metrics: [DrawMetric]) -> NSSize {
        let pad: CGFloat = 12
        let between: CGFloat = 14
        var width = pad * 2
        for (index, metric) in metrics.enumerated() {
            width += 24 + 6 + ringsTextWidth(metric)
            if index < metrics.count - 1 { width += between }
        }
        return NSSize(width: width, height: 44)
    }

    private static func drawRings(_ metrics: [DrawMetric], in bounds: NSRect) {
        let pad: CGFloat = 12
        let between: CGFloat = 14
        var x = pad
        let ringTop = (bounds.height - 24) / 2
        let blockH: CGFloat = 13 + 2 + 14
        let blockTop = (bounds.height - blockH) / 2
        for (index, metric) in metrics.enumerated() {
            let textW = ringsTextWidth(metric)
            let ringRect = rectFromTop(bounds, x: x, top: ringTop, width: 24, height: 24)
            let center = CGPoint(x: ringRect.midX, y: ringRect.midY)
            drawRing(center: center, fraction: metric.fraction, color: metric.color)
            let inner = textWidth(metric.percentText, font: ringInnerFont)
            if inner <= 16 {
                drawText(
                    metric.percentText,
                    in: NSRect(x: center.x - 9, y: center.y - 5, width: 18, height: 10),
                    font: ringInnerFont,
                    color: metric.color,
                    alignment: .center,
                    truncate: false
                )
            }
            let textX = x + 24 + 6
            drawText(
                metric.label,
                in: rectFromTop(bounds, x: textX, top: blockTop, width: textW, height: 13),
                font: ringLabelFont,
                color: HUDPalette.label,
                truncate: false
            )
            drawText(
                metric.percentText,
                in: rectFromTop(bounds, x: textX, top: blockTop + 15, width: textW, height: 14),
                font: ringPercentFont,
                color: metric.color,
                truncate: false
            )
            x += 24 + 6 + textW
            if index < metrics.count - 1 { x += between }
        }
    }

    private static func cardHeaderText(_ hud: HudSummaryPayload) -> (plan: String, spend: String) {
        let plan = hud.plan?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let spend = hud.spendText?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return (plan, spend)
    }

    private static func cardSize(_ metrics: [DrawMetric], hud: HudSummaryPayload) -> NSSize {
        let header = cardHeaderText(hud)
        let headerH: CGFloat = header.plan.isEmpty && header.spend.isEmpty ? 0 : 30
        let height = 10 + headerH + CGFloat(metrics.count) * 22 + 10
        return NSSize(width: 228, height: max(52, height))
    }

    private static func drawCard(_ metrics: [DrawMetric], hud: HudSummaryPayload, in bounds: NSRect) {
        let pad: CGFloat = 10
        let header = cardHeaderText(hud)
        let hasHeader = !header.plan.isEmpty || !header.spend.isEmpty
        var top = pad
        let innerW = max(0, bounds.width - pad * 2)
        if hasHeader {
            let spendW = header.spend.isEmpty ? 0 : textWidth(header.spend, font: cardSpendFont)
            let planW = max(0, innerW - (spendW > 0 ? spendW + 8 : 0))
            if !header.plan.isEmpty {
                drawText(
                    header.plan,
                    in: rectFromTop(bounds, x: pad, top: top, width: planW, height: 16),
                    font: cardPlanFont,
                    color: HUDPalette.plan,
                    truncate: true
                )
            }
            if !header.spend.isEmpty {
                drawText(
                    header.spend,
                    in: rectFromTop(bounds, x: pad + innerW - spendW, top: top, width: spendW, height: 16),
                    font: cardSpendFont,
                    color: HUDPalette.spend,
                    alignment: .right,
                    truncate: false
                )
            }
            top += 22
            let line = rectFromTop(bounds, x: pad, top: top, width: innerW, height: 1)
            HUDPalette.hairline.setFill()
            line.fill()
            top += 8
        }
        let labelW = min(112, max(64, metrics.map { textWidth($0.label, font: cardLabelFont) }.max() ?? 72))
        let percentW = max(32, metrics.map { textWidth($0.percentText, font: cardPercentFont) }.max() ?? 32)
        let gap: CGFloat = 8
        let barW = max(16, innerW - labelW - gap - gap - percentW)
        for metric in metrics {
            drawText(
                metric.label,
                in: rectFromTop(bounds, x: pad, top: top, width: labelW, height: 22),
                font: cardLabelFont,
                color: HUDPalette.label
            )
            drawBar(
                in: rectFromTop(bounds, x: pad + labelW + gap, top: top + (22 - 4.5) / 2, width: barW, height: 4.5),
                fraction: metric.fraction,
                color: metric.color
            )
            drawText(
                metric.percentText,
                in: rectFromTop(bounds, x: pad + innerW - percentW, top: top, width: percentW, height: 22),
                font: cardPercentFont,
                color: metric.color,
                alignment: .right,
                truncate: false
            )
            top += 22
        }
    }

    private static func textLine(_ metrics: [DrawMetric]) -> NSAttributedString {
        let line = NSMutableAttributedString()
        let labelAttrs: [NSAttributedString.Key: Any] = [
            .font: textFont,
            .foregroundColor: HUDPalette.label,
        ]
        let separatorAttrs: [NSAttributedString.Key: Any] = [
            .font: textFont,
            .foregroundColor: HUDPalette.separator,
        ]
        for (index, metric) in metrics.enumerated() {
            if index > 0 {
                line.append(NSAttributedString(string: "  ·  ", attributes: separatorAttrs))
            }
            line.append(NSAttributedString(string: metric.label + " ", attributes: labelAttrs))
            line.append(NSAttributedString(string: metric.percentText, attributes: [
                .font: textPercentFont,
                .foregroundColor: metric.color,
            ]))
        }
        return line
    }

    private static func textPillSize(_ metrics: [DrawMetric]) -> NSSize {
        let textW = ceil(textLine(metrics).boundingRect(
            with: NSSize(width: 10_000, height: 40),
            options: [.usesLineFragmentOrigin, .usesFontLeading]
        ).width)
        return NSSize(width: 10 + 7 + 6 + textW + 14, height: 28)
    }

    private static func drawTextPill(_ metrics: [DrawMetric], level: String, in bounds: NSRect) {
        let dot: CGFloat = 6.5
        let dotRect = rectFromTop(bounds, x: 10, top: (bounds.height - dot) / 2, width: dot, height: dot)
        HUDPalette.levelColor(level).setFill()
        NSBezierPath(ovalIn: dotRect).fill()
        let text = textLine(metrics)
        let textX = bounds.minX + 10 + dot + 6
        let textRect = NSRect(x: textX, y: bounds.minY + 4, width: max(1, bounds.maxX - 12 - textX), height: bounds.height - 8)
        text.draw(with: textRect, options: [.usesLineFragmentOrigin, .usesFontLeading])
    }

    private static func fallbackSize(_ title: String) -> NSSize {
        let textW = textWidth(title, font: fallbackFont)
        return NSSize(width: max(96, 10 + 14 + 6 + textW + 16), height: 28)
    }

    private static func drawFallback(title: String, level: String, in bounds: NSRect) {
        drawCapsule(bounds, radius: 8)
        let color: NSColor
        switch level {
        case "danger": color = HUDPalette.danger
        case "warning": color = HUDPalette.warning
        default: color = HUDPalette.text
        }
        let slot = NSRect(x: bounds.minX + 10, y: bounds.midY - 5.5, width: 14, height: 11)
        let heights: [CGFloat] = [5, 9, 7]
        let barWidth: CGFloat = 2
        let gap: CGFloat = 2
        let total = CGFloat(heights.count) * barWidth + CGFloat(heights.count - 1) * gap
        var x = (slot.minX + (slot.width - total) / 2).rounded()
        color.setFill()
        for height in heights {
            let bar = NSRect(x: x, y: (slot.midY - height / 2).rounded(), width: barWidth, height: height)
            NSBezierPath(roundedRect: bar, xRadius: 1, yRadius: 1).fill()
            x += barWidth + gap
        }
        drawText(
            title,
            in: NSRect(x: bounds.minX + 30, y: bounds.minY, width: max(1, bounds.width - 42), height: bounds.height),
            font: fallbackFont,
            color: color,
            truncate: false
        )
    }
}

@MainActor
private final class FloatingPillView: NSView {
    static let height: CGFloat = 28

    var onLeftClick: (() -> Void)?
    var onRightClick: ((NSEvent) -> Void)?
    var onHover: ((Bool) -> Void)?
    var onDragBegan: (() -> Void)?
    var onDragMoved: ((NSPoint) -> Void)?
    var onDragEnded: (() -> Void)?

    private var title = "Cursor …"
    private var level = "normal"
    private var hud: HudSummaryPayload?
    private var style: FloatingHudStyle = .current
    private var tracking: NSTrackingArea?
    private var dragOriginScreen: NSPoint = .zero
    private var dragWindowOrigin: NSPoint = .zero
    private var dragging = false
    private var suppressDrag = false
    private let dragThreshold: CGFloat = 4

    override init(frame frameRect: NSRect) {
        super.init(frame: frameRect)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    override var isOpaque: Bool { false }

    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }

    override func hitTest(_ point: NSPoint) -> NSView? {
        guard super.hitTest(point) != nil else { return nil }
        return self
    }

    func apply(title: String, level: String, hud: HudSummaryPayload? = nil) {
        self.title = title
        self.level = level
        self.hud = hud
        needsDisplay = true
    }

    func setStyle(_ style: FloatingHudStyle) {
        self.style = style
        needsDisplay = true
    }

    var fittedSize: NSSize {
        FloatingHudRenderer.fittedSize(title: title, hud: hud, style: style)
    }

    override func updateTrackingAreas() {
        super.updateTrackingAreas()
        if let tracking {
            removeTrackingArea(tracking)
        }
        let area = NSTrackingArea(
            rect: bounds,
            options: [.mouseEnteredAndExited, .activeAlways, .inVisibleRect],
            owner: self,
            userInfo: nil
        )
        addTrackingArea(area)
        tracking = area
    }

    override func draw(_ dirtyRect: NSRect) {
        NSColor.clear.setFill()
        bounds.union(dirtyRect).fill()
        FloatingHudRenderer.draw(title: title, level: level, hud: hud, style: style, in: bounds)
    }

    override func mouseEntered(with event: NSEvent) {
        onHover?(true)
    }

    override func mouseExited(with event: NSEvent) {
        onHover?(false)
    }

    override func mouseDown(with event: NSEvent) {
        suppressDrag = event.modifierFlags.contains(.control)
        dragging = false
        guard !suppressDrag else { return }
        dragOriginScreen = NSEvent.mouseLocation
        dragWindowOrigin = window?.frame.origin ?? .zero
    }

    override func mouseDragged(with event: NSEvent) {
        guard !suppressDrag else { return }
        let current = NSEvent.mouseLocation
        let dx = current.x - dragOriginScreen.x
        let dy = current.y - dragOriginScreen.y
        if !dragging {
            if (dx * dx + dy * dy).squareRoot() < dragThreshold { return }
            dragging = true
            onDragBegan?()
        }
        onDragMoved?(NSPoint(x: dragWindowOrigin.x + dx, y: dragWindowOrigin.y + dy))
    }

    override func mouseUp(with event: NSEvent) {
        if suppressDrag || event.modifierFlags.contains(.control) {
            suppressDrag = false
            dragging = false
            onRightClick?(event)
            return
        }
        if dragging {
            dragging = false
            onDragEnded?()
            return
        }
        onLeftClick?()
    }

    override func rightMouseDown(with event: NSEvent) {}

    override func rightMouseUp(with event: NSEvent) {
        onRightClick?(event)
    }
}

private enum HoverChartPalette {
    static let background = NSColor(srgbRed: 24.0 / 255.0, green: 25.0 / 255.0, blue: 29.0 / 255.0, alpha: 0.97)
    static let border = NSColor(srgbRed: 45.0 / 255.0, green: 48.0 / 255.0, blue: 57.0 / 255.0, alpha: 1)
    static let badgeFill = NSColor(srgbRed: 35.0 / 255.0, green: 38.0 / 255.0, blue: 47.0 / 255.0, alpha: 1)
    static let badgeText = NSColor(srgbRed: 229.0 / 255.0, green: 231.0 / 255.0, blue: 235.0 / 255.0, alpha: 1)
    static let muted = NSColor(srgbRed: 139.0 / 255.0, green: 146.0 / 255.0, blue: 165.0 / 255.0, alpha: 1)
    static let title = NSColor(srgbRed: 241.0 / 255.0, green: 245.0 / 255.0, blue: 249.0 / 255.0, alpha: 1)
    static let track = NSColor(srgbRed: 39.0 / 255.0, green: 42.0 / 255.0, blue: 51.0 / 255.0, alpha: 1)
    static let spendFill = NSColor(srgbRed: 31.0 / 255.0, green: 33.0 / 255.0, blue: 40.0 / 255.0, alpha: 1)
    static let spendBorder = NSColor(srgbRed: 42.0 / 255.0, green: 45.0 / 255.0, blue: 54.0 / 255.0, alpha: 1)
    static let spendValue = NSColor(srgbRed: 248.0 / 255.0, green: 250.0 / 255.0, blue: 252.0 / 255.0, alpha: 1)
    static let subtext = NSColor(srgbRed: 148.0 / 255.0, green: 163.0 / 255.0, blue: 184.0 / 255.0, alpha: 1)
    static let modelMeta = NSColor(srgbRed: 203.0 / 255.0, green: 213.0 / 255.0, blue: 225.0 / 255.0, alpha: 1)
    static let staleFill = NSColor(srgbRed: 63.0 / 255.0, green: 42.0 / 255.0, blue: 18.0 / 255.0, alpha: 1)
    static let staleText = NSColor(srgbRed: 251.0 / 255.0, green: 191.0 / 255.0, blue: 36.0 / 255.0, alpha: 1)
    static let grok = NSColor(srgbRed: 56.0 / 255.0, green: 189.0 / 255.0, blue: 248.0 / 255.0, alpha: 1)
    static let gemini = NSColor(srgbRed: 167.0 / 255.0, green: 139.0 / 255.0, blue: 250.0 / 255.0, alpha: 1)
    static let claude = NSColor(srgbRed: 251.0 / 255.0, green: 146.0 / 255.0, blue: 60.0 / 255.0, alpha: 1)
    static let gpt = NSColor(srgbRed: 52.0 / 255.0, green: 211.0 / 255.0, blue: 153.0 / 255.0, alpha: 1)
    static let other = NSColor(srgbRed: 96.0 / 255.0, green: 165.0 / 255.0, blue: 250.0 / 255.0, alpha: 1)
}

@MainActor
private enum HoverChartRenderer {
    static let cardWidth: CGFloat = 336
    static let pad: CGFloat = 14
    static let inner: CGFloat = 308

    static let badgeFont = NSFont.systemFont(ofSize: 11, weight: .semibold)
    static let syncedFont = NSFont.systemFont(ofSize: 11, weight: .medium)
    static let labelFont = NSFont.systemFont(ofSize: 12, weight: .bold)
    static let resetFont = NSFont.systemFont(ofSize: 11, weight: .medium)
    static let percentFont = NSFont.monospacedDigitSystemFont(ofSize: 12, weight: .bold)
    static let spendLabelFont = NSFont.systemFont(ofSize: 11, weight: .semibold)
    static let spendValueFont = NSFont.monospacedDigitSystemFont(ofSize: 16, weight: .bold)
    static let spendSubFont = NSFont.monospacedDigitSystemFont(ofSize: 12, weight: .medium)
    static let tagFont = NSFont.systemFont(ofSize: 11, weight: .medium)
    static let modelTitleFont = NSFont.systemFont(ofSize: 11, weight: .semibold)
    static let modelNameFont = NSFont.systemFont(ofSize: 12, weight: .semibold)
    static let modelMetaFont = NSFont.monospacedDigitSystemFont(ofSize: 11, weight: .medium)

    static func size(for hud: HudSummaryPayload) -> NSSize {
        NSSize(width: cardWidth, height: render(hud, in: NSRect(x: 0, y: 0, width: cardWidth, height: 1), draw: false))
    }

    static func draw(_ hud: HudSummaryPayload, in bounds: NSRect) {
        NSColor.clear.setFill()
        bounds.fill()
        let inset = bounds.insetBy(dx: 0.5, dy: 0.5)
        let path = NSBezierPath(roundedRect: inset, xRadius: 10, yRadius: 10)
        HoverChartPalette.background.setFill()
        path.fill()
        HoverChartPalette.border.setStroke()
        path.lineWidth = 1
        path.stroke()
        _ = render(hud, in: bounds, draw: true)
    }

    @discardableResult
    private static func render(_ hud: HudSummaryPayload, in bounds: NSRect, draw: Bool) -> CGFloat {
        func box(_ x: CGFloat, _ top: CGFloat, _ width: CGFloat, _ height: CGFloat) -> NSRect {
            NSRect(
                x: bounds.minX + x,
                y: bounds.minY + bounds.height - top - height,
                width: width,
                height: height
            )
        }

        let badge = hud.planBadge ?? hud.plan ?? ""
        let synced = hud.syncedText ?? ""
        let stale = hud.staleText ?? ""
        let tags = (hud.extraTags ?? []).filter { !$0.isEmpty }
        let tagText = tags.joined(separator: " · ")
        let models = Array((hud.models ?? []).prefix(3))
        let spendLabel = hud.spendLabel ?? ""
        let spendValue = hud.spendText ?? "—"
        let spendSub = hud.spendSubtext ?? ""
        let showSpend = hud.spendLabel != nil || hud.spendText != nil || hud.spendSubtext != nil || !tags.isEmpty
        var y: CGFloat = pad

        let badgeWidth = min(inner * 0.62, max(48, textWidth(badge, font: badgeFont) + 18))
        if draw {
            if !badge.isEmpty {
                fillRound(box(pad, y, badgeWidth, 22), radius: 11, fill: HoverChartPalette.badgeFill)
                drawText(badge, in: box(pad + 8, y, badgeWidth - 16, 22), font: badgeFont, color: HoverChartPalette.badgeText)
            }
            if !synced.isEmpty {
                let syncedX = pad + badgeWidth + 8
                drawText(
                    synced,
                    in: box(syncedX, y, max(20, cardWidth - pad - syncedX), 22),
                    font: syncedFont,
                    color: HoverChartPalette.muted,
                    alignment: .right
                )
            }
        }
        y += 22

        if !stale.isEmpty {
            y += 8
            if draw {
                fillRound(box(pad, y, inner, 20), radius: 6, fill: HoverChartPalette.staleFill)
                drawText(stale, in: box(pad + 8, y, inner - 16, 20), font: syncedFont, color: HoverChartPalette.staleText)
            }
            y += 20
        }
        y += 12

        for (index, metric) in hud.metrics.enumerated() {
            let presented = percentPresentation(metric.percent, grok: metric.label == "Grok Bot", level: metric.level)
            let percentWidth = min(78, textWidth(presented.text, font: percentFont) + 1)
            let reset = metric.resetText ?? ""
            let resetMax = max(0, inner - percentWidth - 8 - 72)
            let resetWidth = reset.isEmpty ? 0 : min(resetMax, textWidth(reset, font: resetFont) + 1)
            let labelWidth = max(36, inner - percentWidth - (resetWidth > 0 ? resetWidth + 8 : 0) - 8)
            if draw {
                drawText(metric.label, in: box(pad, y, labelWidth, 15), font: labelFont, color: HoverChartPalette.title)
                drawText(
                    presented.text,
                    in: box(pad + inner - percentWidth, y, percentWidth, 15),
                    font: percentFont,
                    color: presented.color,
                    alignment: .right
                )
                if resetWidth > 0 {
                    drawText(
                        reset,
                        in: box(pad + inner - percentWidth - 8 - resetWidth, y, resetWidth, 15),
                        font: resetFont,
                        color: HoverChartPalette.muted,
                        alignment: .right
                    )
                }
            }
            y += 19
            if draw {
                fillRound(box(pad, y, inner, 6), radius: 3, fill: HoverChartPalette.track)
                let fillWidth = quotaFill(metric.percent)
                if fillWidth > 0 {
                    fillRound(box(pad, y, fillWidth, 6), radius: 3, fill: presented.color)
                }
                if let pace = metric.pacingPercent, pace.isFinite {
                    let clamped = min(100, max(0, pace))
                    var markerX = (pad + inner * CGFloat(clamped) / 100 - 1).rounded()
                    markerX = min(max(markerX, 1), cardWidth - 3)
                    fillRound(box(markerX, y - 2, 2, 10), radius: 1, fill: .white)
                }
            }
            y += 6
            y += index == hud.metrics.count - 1 ? 10 : 12
        }

        if showSpend {
            let valueWidth = textWidth(spendValue, font: spendValueFont)
            let subWidth = spendSub.isEmpty ? 0 : textWidth(spendSub, font: spendSubFont)
            let subInline = !spendSub.isEmpty && valueWidth + 8 + subWidth <= inner - 20
            var spendHeight: CGFloat = 8 + 13 + 2 + 20 + 8
            if !spendSub.isEmpty && !subInline { spendHeight += 16 }
            if !tagText.isEmpty { spendHeight += 20 }
            if draw {
                fillRound(
                    box(pad, y, inner, spendHeight),
                    radius: 8,
                    fill: HoverChartPalette.spendFill,
                    stroke: HoverChartPalette.spendBorder
                )
                drawText(spendLabel, in: box(pad + 10, y + 8, inner - 20, 13), font: spendLabelFont, color: HoverChartPalette.subtext)
                drawText(
                    spendValue,
                    in: box(pad + 10, y + 23, max(24, valueWidth + 2), 20),
                    font: spendValueFont,
                    color: HoverChartPalette.spendValue
                )
                if subInline {
                    drawText(
                        spendSub,
                        in: box(pad + 10 + valueWidth + 8, y + 23, max(12, subWidth + 2), 20),
                        font: spendSubFont,
                        color: HoverChartPalette.subtext
                    )
                }
                let afterValue = y + 43
                if !spendSub.isEmpty && !subInline {
                    drawText(spendSub, in: box(pad + 10, afterValue + 2, inner - 20, 14), font: spendSubFont, color: HoverChartPalette.subtext)
                }
                if !tagText.isEmpty {
                    let tagTop = afterValue + ((!spendSub.isEmpty && !subInline) ? 22 : 6)
                    drawText(tagText, in: box(pad + 10, tagTop, inner - 20, 14), font: tagFont, color: HoverChartPalette.modelMeta)
                }
            }
            y += spendHeight
        }

        if !models.isEmpty {
            y += 12
            let title = hud.modelsTitle ?? ""
            if draw, !title.isEmpty {
                drawText(title, in: box(pad, y, inner, 14), font: modelTitleFont, color: HoverChartPalette.subtext)
            }
            y += 20
            for (index, model) in models.enumerated() {
                let meta = model.costText.map { "\(model.tokensText) · \($0)" } ?? model.tokensText
                let metaWidth = min(inner * 0.52, textWidth(meta, font: modelMetaFont) + 1)
                let name = truncate(model.name, limit: 24)
                if draw {
                    drawText(
                        name,
                        in: box(pad, y, max(24, inner - metaWidth - 10), 14),
                        font: modelNameFont,
                        color: HoverChartPalette.title
                    )
                    drawText(
                        meta,
                        in: box(pad + inner - metaWidth, y, metaWidth, 14),
                        font: modelMetaFont,
                        color: HoverChartPalette.modelMeta,
                        alignment: .right
                    )
                }
                y += 17
                if draw {
                    fillRound(box(pad, y, inner, 5), radius: 2.5, fill: HoverChartPalette.track)
                    let share = min(1, max(0, model.share))
                    if share > 0 {
                        let fillWidth = min(inner, max(4, inner * CGFloat(share)))
                        fillRound(box(pad, y, fillWidth, 5), radius: 2.5, fill: familyColor(model.family))
                    }
                }
                y += 5
                if index != models.count - 1 {
                    y += 8
                }
            }
        }

        y += 12
        return y
    }

    private static func quotaFill(_ percent: Double?) -> CGFloat {
        guard let percent, percent.isFinite, percent > 0 else { return 0 }
        if percent >= 100 { return inner }
        return min(inner, max(3, inner * CGFloat(percent) / 100))
    }

    private static func percentPresentation(_ percent: Double?, grok: Bool, level: String) -> (text: String, color: NSColor) {
        guard let percent, percent.isFinite else { return ("—", HoverChartPalette.muted) }
        let text = grok
            ? (percent <= 0 ? "0%" : "\(Int(percent.rounded(.up)))%")
            : "\(Int(percent.rounded()))%"
        return (text, HUDPalette.levelColor(level))
    }

    private static func familyColor(_ family: String) -> NSColor {
        switch family {
        case "grok":
            return HoverChartPalette.grok
        case "gemini":
            return HoverChartPalette.gemini
        case "claude":
            return HoverChartPalette.claude
        case "gpt":
            return HoverChartPalette.gpt
        default:
            return HoverChartPalette.other
        }
    }

    private static func truncate(_ text: String, limit: Int) -> String {
        guard text.count > limit, limit > 1 else { return text }
        let end = text.index(text.startIndex, offsetBy: limit - 1)
        return String(text[..<end]) + "…"
    }

    private static func textWidth(_ text: String, font: NSFont) -> CGFloat {
        ceil((text as NSString).size(withAttributes: [.font: font]).width)
    }

    private static func fillRound(_ rect: NSRect, radius: CGFloat, fill: NSColor, stroke: NSColor? = nil) {
        guard rect.width > 0.5, rect.height > 0.5 else { return }
        let curve = min(radius, rect.width / 2, rect.height / 2)
        let path = NSBezierPath(roundedRect: rect, xRadius: curve, yRadius: curve)
        fill.setFill()
        path.fill()
        if let stroke {
            stroke.setStroke()
            path.lineWidth = 1
            path.stroke()
        }
    }

    private static func drawText(
        _ text: String,
        in rect: NSRect,
        font: NSFont,
        color: NSColor,
        alignment: NSTextAlignment = .left
    ) {
        guard rect.width > 1, rect.height > 1, !text.isEmpty else { return }
        let paragraph = NSMutableParagraphStyle()
        paragraph.alignment = alignment
        paragraph.lineBreakMode = .byTruncatingTail
        let attributes: [NSAttributedString.Key: Any] = [
            .font: font,
            .foregroundColor: color,
            .paragraphStyle: paragraph,
        ]
        let measured = (text as NSString).boundingRect(
            with: NSSize(width: rect.width, height: 4_000),
            options: [.usesLineFragmentOrigin, .usesFontLeading],
            attributes: attributes
        )
        let height = min(rect.height, ceil(measured.height))
        let target = NSRect(x: rect.minX, y: rect.minY + (rect.height - height) / 2, width: rect.width, height: height)
        (text as NSString).draw(with: target, options: [.usesLineFragmentOrigin, .usesFontLeading], attributes: attributes)
    }
}

@MainActor
private final class HoverCardView: NSView {
    private var hud: HudSummaryPayload?
    private var attributed = NSAttributedString()
    private var cachedTextSize = NSSize(width: 80, height: 32)

    override init(frame frameRect: NSRect) {
        super.init(frame: frameRect)
        autoresizingMask = [.width, .height]
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    override var isOpaque: Bool { false }

    func apply(hud: HudSummaryPayload?, tooltip: String, maxTextWidth: CGFloat) {
        self.hud = hud
        if hud == nil {
            cachedTextSize = measureText(tooltip, maxTextWidth: maxTextWidth)
        }
        needsDisplay = true
    }

    func preferredSize() -> NSSize {
        if let hud {
            return HoverChartRenderer.size(for: hud)
        }
        return cachedTextSize
    }

    override func draw(_ dirtyRect: NSRect) {
        if let hud {
            HoverChartRenderer.draw(hud, in: bounds)
            return
        }
        NSColor.clear.setFill()
        dirtyRect.fill()

        let inset = bounds.insetBy(dx: 0.5, dy: 0.5)
        let path = NSBezierPath(roundedRect: inset, xRadius: 8, yRadius: 8)
        HUDPalette.cardFill.setFill()
        path.fill()
        HUDPalette.cardBorder.setStroke()
        path.lineWidth = 1
        path.stroke()
        attributed.draw(
            with: bounds.insetBy(dx: 12, dy: 12),
            options: [.usesLineFragmentOrigin, .usesFontLeading]
        )
    }

    private func measureText(_ text: String, maxTextWidth: CGFloat) -> NSSize {
        let paragraph = NSMutableParagraphStyle()
        paragraph.lineSpacing = 3
        let attributes: [NSAttributedString.Key: Any] = [
            .font: NSFont.monospacedDigitSystemFont(ofSize: 12, weight: .regular),
            .foregroundColor: HUDPalette.text,
            .paragraphStyle: paragraph,
        ]
        let rendered = NSAttributedString(string: text, attributes: attributes)
        attributed = rendered
        let natural = rendered.boundingRect(
            with: NSSize(width: 10_000, height: 400),
            options: [.usesLineFragmentOrigin, .usesFontLeading]
        )
        let textWidth = min(maxTextWidth, max(1, ceil(natural.width)))
        let wrapped = rendered.boundingRect(
            with: NSSize(width: textWidth, height: 8_000),
            options: [.usesLineFragmentOrigin, .usesFontLeading]
        )
        let padding: CGFloat = 12
        return NSSize(
            width: max(80, ceil(wrapped.width) + padding * 2 + 2),
            height: max(32, ceil(wrapped.height) + padding * 2 + 2)
        )
    }
}

@MainActor
private final class FloatingHUDController: NSObject {
    static let originXKey = "floatingHudOriginX"
    static let originYKey = "floatingHudOriginY"

    var onLeftClick: (() -> Void)?
    var onRightClick: ((NSEvent) -> Void)?

    private let panel: NSPanel
    private let hoverPanel: NSPanel
    private let pillView = FloatingPillView(frame: NSRect(x: 0, y: 0, width: 160, height: 26))
    private let hoverView = HoverCardView(frame: .zero)
    private var tooltipText: String?
    private var hoverHud: HudSummaryPayload?
    private var pointerInside = false
    private var isDragging = false
    private var userPlaced: Bool
    private var hasPlacedFrame = false

    var anchorView: NSView { pillView }

    override init() {
        panel = FloatingHUDController.makePanel(
            size: NSSize(width: 160, height: FloatingPillView.height),
            level: .floating
        )
        hoverPanel = FloatingHUDController.makePanel(size: NSSize(width: 220, height: 80), level: .popUpMenu)
        hoverPanel.ignoresMouseEvents = true
        userPlaced = UserDefaults.standard.object(forKey: Self.originXKey) != nil
            && UserDefaults.standard.object(forKey: Self.originYKey) != nil
        super.init()

        panel.contentView = pillView
        hoverPanel.contentView = hoverView
        pillView.apply(title: "Cursor …", level: "normal")
        wirePill()
        applyContentFrame()

        NotificationCenter.default.addObserver(
            self,
            selector: #selector(screenParametersChanged(_:)),
            name: NSApplication.didChangeScreenParametersNotification,
            object: nil
        )
    }

    func owns(window: NSWindow?) -> Bool {
        window === panel || window === hoverPanel
    }

    func containsScreenPoint(_ point: NSPoint) -> Bool {
        panel.frame.contains(point)
    }

    func update(title: String, level: String, tooltip: String?, hud: HudSummaryPayload? = nil) {
        tooltipText = tooltip
        hoverHud = hud
        pillView.apply(title: title, level: level, hud: hud)
        if !isDragging {
            applyContentFrame()
        }
        if pointerInside {
            showHoverIfNeeded()
        } else if hoverPanel.isVisible {
            hideHoverCard()
        }
    }

    func setStyle(_ style: FloatingHudStyle) {
        pillView.setStyle(style)
        if !isDragging {
            applyContentFrame()
        }
        guard panel.isVisible else { return }
        panel.display()
        panel.invalidateShadow()
    }

    func show() {
        applyContentFrame()
        panel.orderFrontRegardless()
        panel.invalidateShadow()
    }

    func hide() {
        pointerInside = false
        hideHoverCard()
        panel.orderOut(nil)
    }

    func resetToDefaultPosition() {
        userPlaced = false
        let defaults = UserDefaults.standard
        defaults.removeObject(forKey: Self.originXKey)
        defaults.removeObject(forKey: Self.originYKey)
        hideHoverCard()
        applyContentFrame()
    }

    func closePanels() {
        hideHoverCard()
        NotificationCenter.default.removeObserver(self)
        hoverPanel.close()
        panel.close()
    }

    private func wirePill() {
        pillView.onLeftClick = { [weak self] in
            guard let self else { return }
            self.hideHoverCard()
            self.onLeftClick?()
        }
        pillView.onRightClick = { [weak self] event in
            guard let self else { return }
            self.hideHoverCard()
            self.onRightClick?(event)
        }
        pillView.onDragBegan = { [weak self] in
            guard let self else { return }
            self.isDragging = true
            self.hideHoverCard()
        }
        pillView.onDragMoved = { [weak self] origin in
            self?.panel.setFrameOrigin(origin)
        }
        pillView.onDragEnded = { [weak self] in
            self?.finishDrag()
        }
        pillView.onHover = { [weak self] inside in
            guard let self else { return }
            self.pointerInside = inside
            if inside {
                self.showHoverIfNeeded()
            } else {
                self.hideHoverCard()
            }
        }
    }

    private func finishDrag() {
        isDragging = false
        userPlaced = true
        let size = cappedSize()
        let proposed = NSPoint(x: panel.frame.maxX - size.width, y: panel.frame.maxY - size.height)
        let visible = visibleFrame(forProposed: proposed, size: size)
        let origin = clamp(proposed, size: size, visible: visible)
        panel.setFrame(NSRect(origin: origin, size: size), display: true)
        panel.invalidateShadow()
        saveOrigin(origin)
        if pointerInside {
            showHoverIfNeeded()
        }
    }

    private func showHoverIfNeeded() {
        guard pointerInside, !isDragging, panel.isVisible else {
            hideHoverCard()
            return
        }
        let trimmed = tooltipText?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        guard hoverHud != nil || !trimmed.isEmpty else {
            hideHoverCard()
            return
        }
        let visible = panel.screen?.visibleFrame
            ?? NSScreen.main?.visibleFrame
            ?? NSRect(x: 0, y: 0, width: 1280, height: 800)
        let maxTextWidth = min(420, max(160, visible.width - 48))
        hoverView.apply(hud: hoverHud, tooltip: trimmed, maxTextWidth: maxTextWidth)
        let size = hoverView.preferredSize()
        hoverView.setFrameSize(size)
        positionHoverCard(size: size)
        hoverPanel.orderFrontRegardless()
        hoverPanel.invalidateShadow()
    }

    func hideHoverCard() {
        guard hoverPanel.isVisible else { return }
        hoverPanel.orderOut(nil)
    }

    private func positionHoverCard(size: NSSize) {
        let pill = panel.frame
        let visible = panel.screen?.visibleFrame ?? visibleFrame(forProposed: pill.origin, size: pill.size)
        var x = pill.midX - size.width / 2
        let margin: CGFloat = 8
        if size.width + margin * 2 <= visible.width {
            x = min(max(x, visible.minX + margin), visible.maxX - size.width - margin)
        } else {
            x = visible.minX
        }
        let gap: CGFloat = 6
        var y = pill.minY - gap - size.height
        if y < visible.minY + margin {
            y = pill.maxY + gap
        }
        if y + size.height > visible.maxY - margin {
            y = max(visible.minY, visible.maxY - size.height)
        }
        hoverPanel.setFrame(NSRect(x: x, y: y, width: size.width, height: size.height), display: true)
    }

    private func applyContentFrame() {
        let size = cappedSize()
        let origin: NSPoint
        if userPlaced {
            let proposed: NSPoint
            if hasPlacedFrame {
                proposed = NSPoint(x: panel.frame.maxX - size.width, y: panel.frame.maxY - size.height)
            } else if let saved = savedOrigin() {
                proposed = saved
            } else {
                proposed = defaultOrigin(for: size)
            }
            let visible = visibleFrame(forProposed: proposed, size: size)
            origin = clamp(proposed, size: size, visible: visible)
            if let previous = savedOrigin() {
                if previous.x != origin.x || previous.y != origin.y {
                    saveOrigin(origin)
                }
            } else {
                saveOrigin(origin)
            }
        } else {
            origin = defaultOrigin(for: size)
        }
        hasPlacedFrame = true
        let frame = NSRect(origin: origin, size: size)
        guard panel.frame != frame else { return }
        panel.setFrame(frame, display: panel.isVisible)
        if panel.isVisible {
            panel.invalidateShadow()
        }
        if hoverPanel.isVisible {
            positionHoverCard(size: hoverPanel.frame.size)
        }
    }

    private func cappedSize() -> NSSize {
        let raw = pillView.fittedSize
        let visible = panel.screen?.visibleFrame
            ?? NSScreen.main?.visibleFrame
            ?? NSScreen.screens.first?.visibleFrame
            ?? NSRect(x: 0, y: 0, width: 1440, height: 900)
        let maxWidth = max(96, visible.width - 16)
        return NSSize(width: min(max(raw.width, 96), maxWidth), height: raw.height)
    }

    /// Places the pill near Cursor's top-right title bar: 160pt in from the right, 8pt below the visible top.
    private func defaultOrigin(for size: NSSize) -> NSPoint {
        let visible = (NSScreen.main ?? NSScreen.screens.first)?.visibleFrame
            ?? NSRect(x: 0, y: 0, width: 1440, height: 900)
        let origin = NSPoint(
            x: visible.maxX - 160 - size.width,
            y: visible.maxY - 8 - size.height
        )
        return clamp(origin, size: size, visible: visible)
    }

    private func savedOrigin() -> NSPoint? {
        let defaults = UserDefaults.standard
        guard defaults.object(forKey: Self.originXKey) != nil,
              defaults.object(forKey: Self.originYKey) != nil else {
            return nil
        }
        return NSPoint(
            x: defaults.double(forKey: Self.originXKey),
            y: defaults.double(forKey: Self.originYKey)
        )
    }

    private func saveOrigin(_ origin: NSPoint) {
        let defaults = UserDefaults.standard
        defaults.set(Double(origin.x), forKey: Self.originXKey)
        defaults.set(Double(origin.y), forKey: Self.originYKey)
    }

    private func visibleFrame(forProposed origin: NSPoint, size: NSSize) -> NSRect {
        let proposed = NSRect(origin: origin, size: size)
        let screens = NSScreen.screens
        guard let first = screens.first else {
            return NSRect(x: 0, y: 0, width: 1280, height: 800)
        }
        let overlapping = screens.filter { intersectionArea($0.visibleFrame, proposed) > 0 }
        if let best = overlapping.max(by: {
            intersectionArea($0.visibleFrame, proposed) < intersectionArea($1.visibleFrame, proposed)
        }) {
            return best.visibleFrame
        }
        let center = NSPoint(x: origin.x + size.width / 2, y: origin.y + size.height / 2)
        let nearest = screens.min(by: {
            distanceSquared(center, to: $0.visibleFrame) < distanceSquared(center, to: $1.visibleFrame)
        }) ?? first
        return nearest.visibleFrame
    }

    private func clamp(_ origin: NSPoint, size: NSSize, visible: NSRect) -> NSPoint {
        let maxX = max(visible.minX, visible.maxX - size.width)
        let maxY = max(visible.minY, visible.maxY - size.height)
        return NSPoint(
            x: min(max(origin.x, visible.minX), maxX),
            y: min(max(origin.y, visible.minY), maxY)
        )
    }

    private func intersectionArea(_ a: NSRect, _ b: NSRect) -> CGFloat {
        let hit = a.intersection(b)
        if hit.isNull { return 0 }
        return hit.width * hit.height
    }

    private func distanceSquared(_ point: NSPoint, to rect: NSRect) -> CGFloat {
        let dx = max(rect.minX - point.x, max(0, point.x - rect.maxX))
        let dy = max(rect.minY - point.y, max(0, point.y - rect.maxY))
        return dx * dx + dy * dy
    }

    @objc private func screenParametersChanged(_ notification: Notification) {
        guard notification.name == NSApplication.didChangeScreenParametersNotification, !isDragging else { return }
        applyContentFrame()
    }

    private static func makePanel(size: NSSize, level: NSWindow.Level) -> NSPanel {
        let panel = NSPanel(
            contentRect: NSRect(origin: .zero, size: size),
            styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered,
            defer: false
        )
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = true
        panel.level = level
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
        panel.isReleasedWhenClosed = false
        panel.hidesOnDeactivate = false
        panel.isMovableByWindowBackground = false
        panel.animationBehavior = .none
        panel.isExcludedFromWindowsMenu = true
        return panel
    }
}

@MainActor
private final class AppDelegate: NSObject, NSApplicationDelegate, NSMenuDelegate, NSPopoverDelegate {
    private var statusItem: NSStatusItem!
    private let popover = NSPopover()
    private let webViewController = DashboardWebViewController()
    private lazy var contextMenu: NSMenu = buildContextMenu()
    private var openMenuItem: NSMenuItem?
    private var refreshMenuItem: NSMenuItem?
    private var quitMenuItem: NSMenuItem?
    private var toggleFloatingHudItem: NSMenuItem?
    private var resetFloatingHudItem: NSMenuItem?
    private var hudStyleMenuItem: NSMenuItem?
    private var hudStyleItems: [FloatingHudStyle: NSMenuItem] = [:]
    private var floatingHud: FloatingHUDController?
    private var pillDismissedPopover = false
    private var currentLanguage: String = AppDelegate.resolveHostLanguage()

    private static let floatingHudEnabledKey = "floatingHudEnabled"

    private var serverProcess: Process?
    private var stdinPipe: Pipe?
    private var stdoutPipe: Pipe?
    private var statusTimer: Timer?

    private var serverPort: Int?
    private var sessionToken: String?
    private var isTerminating = false

    private let urlSession: URLSession = {
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = 3.0
        config.timeoutIntervalForResource = 5.0
        return URLSession(configuration: config)
    }()

    func applicationDidFinishLaunching(_ notification: Notification) {
        setupStatusItem()
        setupPopover()
        setupFloatingHud()
        startSidecar()
    }

    func applicationWillTerminate(_ notification: Notification) {
        isTerminating = true
        statusTimer?.invalidate()
        statusTimer = nil
        floatingHud?.closePanels()
        floatingHud = nil
        terminateSidecar()
    }

    private func setupStatusItem() {
        statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        guard let button = statusItem.button else { return }
        button.title = "Cursor …"
        button.font = NSFont.monospacedDigitSystemFont(ofSize: NSFont.systemFontSize, weight: .regular)
        button.target = self
        button.action = #selector(handleStatusClick(_:))
        button.sendAction(on: [.leftMouseUp, .rightMouseUp])
    }

    private func setupPopover() {
        popover.contentSize = NSSize(width: 500, height: 720)
        popover.behavior = .transient
        popover.animates = true
        popover.appearance = NSAppearance(named: .darkAqua)
        popover.delegate = self
        popover.contentViewController = webViewController
    }

    private var isFloatingHudEnabled: Bool {
        let defaults = UserDefaults.standard
        guard defaults.object(forKey: Self.floatingHudEnabledKey) != nil else { return true }
        return defaults.bool(forKey: Self.floatingHudEnabledKey)
    }

    private func setupFloatingHud() {
        let hud = FloatingHUDController()
        hud.onLeftClick = { [weak self] in
            self?.handlePillLeftClick()
        }
        hud.onRightClick = { [weak self] event in
            self?.showPillContextMenu(event)
        }
        floatingHud = hud
        if isFloatingHudEnabled {
            hud.show()
        }
    }

    private func handlePillLeftClick() {
        if pillDismissedPopover || popover.isShown {
            pillDismissedPopover = false
            if popover.isShown {
                popover.performClose(nil)
            }
            return
        }
        openPopover(relativeTo: floatingHud?.anchorView)
    }

    private func buildContextMenu() -> NSMenu {
        let menu = NSMenu()
        menu.delegate = self
        let copy = Self.menuCopy(for: currentLanguage)

        let openItem = NSMenuItem(title: copy.openDashboard, action: #selector(openDashboardMenuAction), keyEquivalent: "")
        openItem.target = self
        menu.addItem(openItem)
        self.openMenuItem = openItem

        let refreshItem = NSMenuItem(title: copy.refreshNow, action: #selector(refreshNowMenuAction), keyEquivalent: "r")
        refreshItem.target = self
        menu.addItem(refreshItem)
        self.refreshMenuItem = refreshItem

        menu.addItem(.separator())

        let toggleItem = NSMenuItem(title: copy.toggleFloatingHud, action: #selector(toggleFloatingHudMenuAction), keyEquivalent: "")
        toggleItem.target = self
        toggleItem.state = isFloatingHudEnabled ? .on : .off
        menu.addItem(toggleItem)
        self.toggleFloatingHudItem = toggleItem

        let styleMenu = NSMenu()
        styleMenu.autoenablesItems = false
        let styleParent = NSMenuItem(title: copy.hudStyleMenu, action: nil, keyEquivalent: "")
        styleParent.submenu = styleMenu
        for style in FloatingHudStyle.allCases {
            let item = NSMenuItem(
                title: copy.hudStyleTitle(for: style),
                action: #selector(selectFloatingHudStyle(_:)),
                keyEquivalent: ""
            )
            item.target = self
            item.representedObject = style.rawValue
            item.state = FloatingHudStyle.current == style ? .on : .off
            item.isEnabled = true
            styleMenu.addItem(item)
            hudStyleItems[style] = item
        }
        menu.addItem(styleParent)
        self.hudStyleMenuItem = styleParent

        let resetItem = NSMenuItem(title: copy.resetFloatingHud, action: #selector(resetFloatingHudMenuAction), keyEquivalent: "")
        resetItem.target = self
        menu.addItem(resetItem)
        self.resetFloatingHudItem = resetItem

        menu.addItem(.separator())

        let quitItem = NSMenuItem(title: copy.quitApp, action: #selector(quitAppMenuAction), keyEquivalent: "q")
        quitItem.target = self
        menu.addItem(quitItem)
        self.quitMenuItem = quitItem

        return menu
    }

    private func applyMenuLanguage(_ rawLanguage: String?) {
        let resolved = Self.resolveLanguage(rawLanguage)
        guard resolved != currentLanguage else { return }
        currentLanguage = resolved
        let copy = Self.menuCopy(for: resolved)
        openMenuItem?.title = copy.openDashboard
        refreshMenuItem?.title = copy.refreshNow
        toggleFloatingHudItem?.title = copy.toggleFloatingHud
        hudStyleMenuItem?.title = copy.hudStyleMenu
        for (style, item) in hudStyleItems {
            item.title = copy.hudStyleTitle(for: style)
        }
        resetFloatingHudItem?.title = copy.resetFloatingHud
        quitMenuItem?.title = copy.quitApp
    }

    func popoverDidClose(_ notification: Notification) {
        if let event = NSApp.currentEvent,
           event.type == .leftMouseDown || event.type == .leftMouseUp,
           (floatingHud?.owns(window: event.window) == true
            || floatingHud?.containsScreenPoint(NSEvent.mouseLocation) == true) {
            pillDismissedPopover = true
        }
        pollStatus()
    }

    @objc private func handleStatusClick(_ sender: Any?) {
        guard let event = NSApp.currentEvent else {
            togglePopover()
            return
        }
        let isRightClick =
            event.type == .rightMouseUp ||
            (event.type == .leftMouseUp && event.modifierFlags.contains(.control))
        if isRightClick {
            showContextMenu()
        } else {
            togglePopover()
        }
    }

    private func showContextMenu() {
        if popover.isShown {
            popover.performClose(nil)
        }
        pillDismissedPopover = false
        guard let button = statusItem.button else { return }
        statusItem.menu = contextMenu
        button.performClick(nil)
        statusItem.menu = nil
    }

    private func showPillContextMenu(_ event: NSEvent) {
        if popover.isShown {
            popover.performClose(nil)
        }
        pillDismissedPopover = false
        guard let view = floatingHud?.anchorView else { return }
        let point = view.convert(event.locationInWindow, from: nil)
        contextMenu.popUp(positioning: nil, at: point, in: view)
    }

    func menuWillOpen(_ menu: NSMenu) {
        guard menu === contextMenu else { return }
        toggleFloatingHudItem?.state = isFloatingHudEnabled ? .on : .off
        let selectedStyle = FloatingHudStyle.current
        for (style, item) in hudStyleItems {
            item.state = style == selectedStyle ? .on : .off
        }
    }

    func menuDidClose(_ menu: NSMenu) {
        statusItem.menu = nil
    }

    @objc private func openDashboardMenuAction() {
        openPopover()
    }

    @objc private func refreshNowMenuAction() {
        triggerRefreshCommand()
    }

    @objc private func quitAppMenuAction() {
        NSApp.terminate(nil)
    }

    @objc private func toggleFloatingHudMenuAction() {
        let enabled = !isFloatingHudEnabled
        UserDefaults.standard.set(enabled, forKey: Self.floatingHudEnabledKey)
        toggleFloatingHudItem?.state = enabled ? .on : .off
        if enabled {
            floatingHud?.show()
        } else {
            floatingHud?.hide()
        }
    }

    @objc private func selectFloatingHudStyle(_ sender: NSMenuItem) {
        guard let raw = sender.representedObject as? String,
              let style = FloatingHudStyle(rawValue: raw) else { return }
        style.persist()
        for (candidate, item) in hudStyleItems {
            item.state = candidate == style ? .on : .off
        }
        floatingHud?.setStyle(style)
    }

    @objc private func resetFloatingHudMenuAction() {
        floatingHud?.resetToDefaultPosition()
        if isFloatingHudEnabled {
            floatingHud?.show()
        }
    }

    private func togglePopover() {
        if popover.isShown {
            popover.performClose(nil)
        } else {
            openPopover()
        }
    }

    private func openPopover(relativeTo anchor: NSView? = nil) {
        let positioningView = anchor ?? statusItem.button
        guard let positioningView, positioningView.window != nil else { return }
        NSApp.activate(ignoringOtherApps: true)
        popover.show(relativeTo: positioningView.bounds, of: positioningView, preferredEdge: .minY)
        popover.contentViewController?.view.window?.makeKey()
    }

    private func startSidecar() {
        let resourceURL = Bundle.main.resourceURL
        guard let nodePath = locateNodeExecutable(resourceURL: resourceURL),
              let serverURL = locateServerScript(resourceURL: resourceURL) else {
            updateStatusButton(title: "Cursor ⚠", level: "normal")
            return
        }

        let process = Process()
        process.executableURL = URL(fileURLWithPath: nodePath)
        process.arguments = [serverURL.path]

        let stdout = Pipe()
        let stdin = Pipe()
        process.standardOutput = stdout
        process.standardInput = stdin
        process.standardError = FileHandle.nullDevice

        process.terminationHandler = { [weak self] _ in
            DispatchQueue.main.async {
                guard let self, !self.isTerminating else { return }
                self.updateStatusButton(title: "Cursor ⚠", level: "normal")
            }
        }

        self.serverProcess = process
        self.stdinPipe = stdin
        self.stdoutPipe = stdout

        do {
            try process.run()
        } catch {
            updateStatusButton(title: "Cursor ⚠", level: "normal")
            return
        }

        let readHandle = stdout.fileHandleForReading
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            let lineData = Self.readFirstLine(from: readHandle)
            readHandle.readabilityHandler = { handle in
                let chunk = handle.availableData
                if chunk.isEmpty {
                    handle.readabilityHandler = nil
                }
            }
            guard let lineData,
                  let startup = try? JSONDecoder().decode(StartupPayload.self, from: lineData) else {
                DispatchQueue.main.async {
                    self?.updateStatusButton(title: "Cursor ⚠", level: "normal")
                }
                return
            }
            DispatchQueue.main.async {
                self?.onServerReady(port: startup.port, token: startup.token)
            }
        }
    }

    private func onServerReady(port: Int, token: String) {
        serverPort = port
        sessionToken = token
        webViewController.loadDashboard(port: port, token: token)
        pollStatus()
        statusTimer?.invalidate()
        let timer = Timer.scheduledTimer(withTimeInterval: 5.0, repeats: true) { [weak self] _ in
            Task { @MainActor in
                self?.pollStatus()
            }
        }
        RunLoop.main.add(timer, forMode: .common)
        statusTimer = timer
    }

    private func pollStatus() {
        guard let port = serverPort, let token = sessionToken else { return }
        var components = URLComponents()
        components.scheme = "http"
        components.host = "127.0.0.1"
        components.port = port
        components.path = "/status"
        components.queryItems = [URLQueryItem(name: "token", value: token)]
        guard let url = components.url else { return }

        urlSession.dataTask(with: url) { [weak self] data, response, error in
            guard error == nil,
                  let http = response as? HTTPURLResponse,
                  http.statusCode == 200,
                  let data,
                  let payload = try? JSONDecoder().decode(StatusPayload.self, from: data) else {
                return
            }
            DispatchQueue.main.async {
                self?.applyMenuLanguage(payload.language)
                self?.updateStatusButton(title: payload.title, level: payload.level, tooltip: payload.tooltip, hud: payload.hud)
            }
        }.resume()
    }

    private func triggerRefreshCommand() {
        guard let port = serverPort, let token = sessionToken else { return }
        var components = URLComponents()
        components.scheme = "http"
        components.host = "127.0.0.1"
        components.port = port
        components.path = "/command"
        guard let url = components.url else { return }

        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue(token, forHTTPHeaderField: "X-Session-Token")
        request.httpBody = Data("{\"type\":\"refresh\"}".utf8)

        urlSession.dataTask(with: request) { [weak self] _, _, _ in
            DispatchQueue.main.async {
                self?.pollStatus()
            }
        }.resume()
    }

    private func updateStatusButton(title: String, level: String, tooltip: String? = nil, hud: HudSummaryPayload? = nil) {
        floatingHud?.update(title: title, level: level, tooltip: tooltip, hud: hud)
        guard let button = statusItem.button else { return }
        let font = NSFont.monospacedDigitSystemFont(ofSize: NSFont.systemFontSize, weight: .regular)
        switch level {
        case "danger":
            button.attributedTitle = NSAttributedString(
                string: title,
                attributes: [
                    .font: font,
                    .foregroundColor: NSColor.systemRed,
                ]
            )
        case "warning":
            button.attributedTitle = NSAttributedString(
                string: title,
                attributes: [
                    .font: font,
                    .foregroundColor: NSColor.systemOrange,
                ]
            )
        default:
            button.attributedTitle = NSAttributedString(
                string: title,
                attributes: [
                    .font: font,
                ]
            )
        }
        button.toolTip = tooltip
    }

    private func terminateSidecar() {
        stdoutPipe?.fileHandleForReading.readabilityHandler = nil
        try? stdinPipe?.fileHandleForWriting.close()
        stdinPipe = nil

        guard let process = serverProcess else { return }
        serverProcess = nil

        if process.isRunning {
            let pid = process.processIdentifier
            process.terminate()
            let deadline = Date().addingTimeInterval(0.5)
            while process.isRunning && Date() < deadline {
                Thread.sleep(forTimeInterval: 0.02)
            }
            if process.isRunning && pid > 0 {
                kill(pid, SIGKILL)
            }
        }
    }

    private func locateNodeExecutable(resourceURL: URL?) -> String? {
        let fm = FileManager.default
        var candidates: [String] = []

        if let envNode = ProcessInfo.processInfo.environment["NODE_BIN"], !envNode.isEmpty {
            candidates.append(envNode)
        }

        if let nodePathFile = resourceURL?.appendingPathComponent("node-path.txt"),
           let recorded = try? String(contentsOf: nodePathFile, encoding: .utf8) {
            let trimmed = recorded.trimmingCharacters(in: .whitespacesAndNewlines)
            if !trimmed.isEmpty {
                candidates.append(trimmed)
            }
        }

        candidates.append(contentsOf: [
            "/opt/homebrew/bin/node",
            "/usr/local/bin/node",
            "/usr/bin/node",
        ])

        if let pathEnv = ProcessInfo.processInfo.environment["PATH"] {
            for dir in pathEnv.split(separator: ":") {
                candidates.append(URL(fileURLWithPath: String(dir)).appendingPathComponent("node").path)
            }
        }

        for candidate in candidates where fm.isExecutableFile(atPath: candidate) {
            return candidate
        }
        return nil
    }

    private func locateServerScript(resourceURL: URL?) -> URL? {
        let fm = FileManager.default
        if let bundled = resourceURL?.appendingPathComponent("menubar-server.cjs"),
           fm.fileExists(atPath: bundled.path) {
            return bundled
        }
        let fallback = URL(fileURLWithPath: fm.currentDirectoryPath)
            .appendingPathComponent("dist/menubar-server.cjs")
        if fm.fileExists(atPath: fallback.path) {
            return fallback
        }
        return nil
    }

    private static let menuCopyByLanguage: [String: MenuCopy] = [
        "zh-TW": MenuCopy(openDashboard: "開啟儀表板", refreshNow: "立即刷新", toggleFloatingHud: "顯示懸浮狀態列", resetFloatingHud: "重設懸浮位置", quitApp: "結束 Cursor Usage Monitor", hudStyleMenu: "懸浮樣式", hudStyleBars: "進度條膠囊", hudStyleRings: "環形儀表", hudStyleCard: "迷你直立卡片", hudStyleText: "完整文字膠囊"),
        "zh-CN": MenuCopy(openDashboard: "打开仪表板", refreshNow: "立即刷新", toggleFloatingHud: "显示悬浮状态栏", resetFloatingHud: "重置悬浮位置", quitApp: "退出 Cursor Usage Monitor", hudStyleMenu: "悬浮样式", hudStyleBars: "进度条胶囊", hudStyleRings: "环形仪表", hudStyleCard: "迷你直立卡片", hudStyleText: "完整文字胶囊"),
        "en": MenuCopy(openDashboard: "Open Dashboard", refreshNow: "Refresh Now", toggleFloatingHud: "Show Floating HUD", resetFloatingHud: "Reset HUD Position", quitApp: "Quit Cursor Usage Monitor", hudStyleMenu: "Floating HUD Style", hudStyleBars: "Progress Bars", hudStyleRings: "Ring Gauges", hudStyleCard: "Mini Card", hudStyleText: "Full Text Pill"),
        "ja": MenuCopy(openDashboard: "ダッシュボードを開く", refreshNow: "今すぐ更新", toggleFloatingHud: "フローティング HUD を表示", resetFloatingHud: "HUD の位置をリセット", quitApp: "Cursor Usage Monitor を終了", hudStyleMenu: "フローティングスタイル", hudStyleBars: "プログレスバー", hudStyleRings: "リングゲージ", hudStyleCard: "ミニカード", hudStyleText: "全文ピル"),
        "ko": MenuCopy(openDashboard: "대시보드 열기", refreshNow: "지금 새로고침", toggleFloatingHud: "플로팅 HUD 표시", resetFloatingHud: "HUD 위치 재설정", quitApp: "Cursor Usage Monitor 종료", hudStyleMenu: "플로팅 스타일", hudStyleBars: "진행 막대", hudStyleRings: "링 게이지", hudStyleCard: "미니 카드", hudStyleText: "전체 텍스트 필"),
        "es": MenuCopy(openDashboard: "Abrir panel", refreshNow: "Actualizar ahora", toggleFloatingHud: "Mostrar HUD flotante", resetFloatingHud: "Restablecer posición del HUD", quitApp: "Salir de Cursor Usage Monitor", hudStyleMenu: "Estilo del HUD", hudStyleBars: "Barras de progreso", hudStyleRings: "Indicadores de anillo", hudStyleCard: "Tarjeta mini", hudStyleText: "Píldora de texto"),
        "fr": MenuCopy(openDashboard: "Ouvrir le tableau de bord", refreshNow: "Actualiser", toggleFloatingHud: "Afficher le HUD flottant", resetFloatingHud: "Réinitialiser la position du HUD", quitApp: "Quitter Cursor Usage Monitor", hudStyleMenu: "Style du HUD", hudStyleBars: "Barres de progression", hudStyleRings: "Jauges circulaires", hudStyleCard: "Mini carte", hudStyleText: "Pilule texte complet"),
        "de": MenuCopy(openDashboard: "Dashboard öffnen", refreshNow: "Jetzt aktualisieren", toggleFloatingHud: "Schwebendes HUD anzeigen", resetFloatingHud: "HUD-Position zurücksetzen", quitApp: "Cursor Usage Monitor beenden", hudStyleMenu: "HUD-Stil", hudStyleBars: "Fortschrittsbalken", hudStyleRings: "Ringanzeigen", hudStyleCard: "Minikarte", hudStyleText: "Volltext-Pille"),
        "pt-BR": MenuCopy(openDashboard: "Abrir painel", refreshNow: "Atualizar agora", toggleFloatingHud: "Mostrar HUD flutuante", resetFloatingHud: "Redefinir posição do HUD", quitApp: "Sair do Cursor Usage Monitor", hudStyleMenu: "Estilo do HUD", hudStyleBars: "Barras de progresso", hudStyleRings: "Medidores de anel", hudStyleCard: "Mini cartão", hudStyleText: "Pílula de texto"),
        "ru": MenuCopy(openDashboard: "Открыть панель", refreshNow: "Обновить сейчас", toggleFloatingHud: "Показать плавающий HUD", resetFloatingHud: "Сбросить положение HUD", quitApp: "Завершить Cursor Usage Monitor", hudStyleMenu: "Стиль HUD", hudStyleBars: "Индикаторы прогресса", hudStyleRings: "Кольцевые индикаторы", hudStyleCard: "Мини-карточка", hudStyleText: "Текстовая капсула"),
    ]

    private static func menuCopy(for language: String) -> MenuCopy {
        menuCopyByLanguage[language] ?? menuCopyByLanguage["en"]!
    }

    private static func resolveHostLanguage() -> String {
        let preferred = Locale.preferredLanguages.first ?? Locale.current.identifier
        return resolveLanguage(preferred)
    }

    private static func resolveLanguage(_ raw: String?) -> String {
        guard let raw else { return "en" }
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty { return "en" }
        let normalized = trimmed.lowercased()
            .replacingOccurrences(of: "_", with: "-")
            .split(separator: ".")
            .first
            .map(String.init) ?? ""
        if normalized.hasPrefix("zh") {
            if normalized.hasPrefix("zh-tw")
                || normalized.hasPrefix("zh-hk")
                || normalized.hasPrefix("zh-mo")
                || normalized.contains("-hant") {
                return "zh-TW"
            }
            return "zh-CN"
        }
        if normalized.hasPrefix("ja") { return "ja" }
        if normalized.hasPrefix("ko") { return "ko" }
        if normalized.hasPrefix("es") { return "es" }
        if normalized.hasPrefix("fr") { return "fr" }
        if normalized.hasPrefix("de") { return "de" }
        if normalized.hasPrefix("pt") { return "pt-BR" }
        if normalized.hasPrefix("ru") { return "ru" }
        return "en"
    }

    private nonisolated static func readFirstLine(from handle: FileHandle) -> Data? {
        var buffer = Data()
        while true {
            let chunk = handle.availableData
            if chunk.isEmpty {
                return buffer.isEmpty ? nil : buffer
            }
            if let newlineIndex = chunk.firstIndex(of: 0x0A) {
                buffer.append(chunk[..<newlineIndex])
                return buffer
            }
            buffer.append(chunk)
            if buffer.count > 16_384 {
                return buffer
            }
        }
    }
}

MainActor.assumeIsolated {
    let app = NSApplication.shared
    let delegate = AppDelegate()
    app.delegate = delegate
    app.setActivationPolicy(.accessory)
    app.run()
}
