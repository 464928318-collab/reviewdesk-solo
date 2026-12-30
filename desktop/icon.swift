// Run: swift icon.swift /path/to/AppIcon.iconset /path/to/AppIcon.icns
import AppKit
import CoreGraphics
import ImageIO
import UniformTypeIdentifiers

let colorSpace = CGColorSpace(name: CGColorSpace.sRGB)!
func color(_ hex: UInt32, _ alpha: CGFloat = 1) -> CGColor {
    let channels = [16, 8, 0].map { CGFloat((hex >> $0) & 255) / 255 }
    return CGColor(colorSpace: colorSpace, components: channels + [alpha])!
}
func gradient(_ values: [CGColor], _ stops: [CGFloat]) -> CGGradient {
    CGGradient(colorsSpace: colorSpace, colors: values as CFArray, locations: stops)!
}
func point(_ x: CGFloat, _ y: CGFloat) -> CGPoint { .init(x: x, y: y) }
func draw(_ c: CGContext, _ size: Int) {
    c.translateBy(x: 0, y: CGFloat(size))
    c.scaleBy(x: CGFloat(size) / 1024, y: -CGFloat(size) / 1024)
    let tile = CGMutablePath()
    tile.move(to: point(395, 100))
    tile.addLine(to: point(629, 100))
    tile.addCurve(to: point(924, 395), control1: point(846, 100), control2: point(924, 178))
    tile.addLine(to: point(924, 629))
    tile.addCurve(to: point(629, 924), control1: point(924, 846), control2: point(846, 924))
    tile.addLine(to: point(395, 924))
    tile.addCurve(to: point(100, 629), control1: point(178, 924), control2: point(100, 846))
    tile.addLine(to: point(100, 395))
    tile.addCurve(to: point(395, 100), control1: point(100, 178), control2: point(178, 100))
    tile.closeSubpath()
    let scale = CGFloat(size) / 1024
    c.saveGState()
    c.setShadow(offset: CGSize(width: 0, height: -12 * scale), blur: 18 * scale, color: color(0x062521, 0.28))
    c.addPath(tile); c.setFillColor(color(0x063C37)); c.fillPath()
    c.restoreGState()
    c.saveGState()
    c.addPath(tile); c.clip()
    c.drawLinearGradient(gradient([color(0x14655E), color(0x073D3B), color(0x062626)], [0, 0.58, 1]),
                         start: point(385, 100), end: point(622, 925), options: [.drawsBeforeStartLocation, .drawsAfterEndLocation])
    c.drawRadialGradient(gradient([color(0x5FC7A8, 0.34), color(0x138681, 0)], [0, 1]),
                         startCenter: point(222, 104), startRadius: 0, endCenter: point(222, 104), endRadius: 668, options: [])
    c.addPath(tile); c.setLineWidth(10); c.setStrokeColor(color(0x9FF5D8, 0.18)); c.strokePath()
    c.restoreGState()

    // Three framing corners, completed by the review check in the fourth.
    let frame = CGMutablePath()
    frame.move(to: point(255, 417)); frame.addLine(to: point(255, 354))
    frame.addCurve(to: point(329, 280), control1: point(255, 304), control2: point(279, 280))
    frame.addLine(to: point(393, 280))
    frame.move(to: point(631, 280)); frame.addLine(to: point(695, 280))
    frame.addCurve(to: point(769, 354), control1: point(745, 280), control2: point(769, 304))
    frame.addLine(to: point(769, 417))
    frame.move(to: point(255, 607)); frame.addLine(to: point(255, 670))
    frame.addCurve(to: point(329, 744), control1: point(255, 720), control2: point(279, 744))
    frame.addLine(to: point(393, 744))
    c.setLineCap(.round); c.setLineJoin(.round); c.setLineWidth(size <= 32 ? 58 : 45)
    c.setStrokeColor(color(0xD9FFF2)); c.addPath(frame); c.strokePath()

    let play = CGMutablePath()
    play.move(to: point(406, 396))
    play.addCurve(to: point(464, 364), control1: point(406, 363), control2: point(434, 347))
    play.addLine(to: point(661, 478))
    play.addCurve(to: point(661, 546), control1: point(692, 496), control2: point(692, 528))
    play.addLine(to: point(464, 660))
    play.addCurve(to: point(406, 628), control1: point(434, 677), control2: point(406, 661))
    play.closeSubpath()
    c.saveGState()
    c.setShadow(offset: CGSize(width: 0, height: -7 * scale), blur: 20 * scale, color: color(0x001A16, 0.4))
    c.addPath(play); c.setFillColor(color(0x62DDB4)); c.fillPath()
    c.restoreGState()
    c.saveGState()
    c.addPath(play); c.clip()
    c.drawLinearGradient(gradient([color(0xA4FFE0), color(0x48ECB9)], [0, 1]),
                         start: point(435, 361), end: point(578, 657), options: [.drawsBeforeStartLocation, .drawsAfterEndLocation])
    c.restoreGState()
    c.setLineWidth(size <= 32 ? 66 : 54)
    c.setStrokeColor(color(0x67F8C8))
    c.move(to: point(603, 688)); c.addLine(to: point(668, 747)); c.addLine(to: point(791, 610)); c.strokePath()
}

let dir = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
for dimension in [16, 32, 128, 256, 512] {
    for density in [1, 2] {
        let px = dimension * density
        let bitmap = CGContext(data: nil, width: px, height: px, bitsPerComponent: 8, bytesPerRow: 0,
                               space: colorSpace, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
        draw(bitmap, px)
        let suffix = density == 1 ? "" : "@2x"
        let dest = dir.appendingPathComponent("icon_\(dimension)x\(dimension)\(suffix).png")
        let out = CGImageDestinationCreateWithURL(dest as CFURL, UTType.png.identifier as CFString, 1, nil)!
        CGImageDestinationAddImage(out, bitmap.makeImage()!, nil)
        precondition(CGImageDestinationFinalize(out))
    }
}

// Modern ICNS chunks use sRGB PNG payloads for every standard and retina size.
func number(_ n: Int) -> Data {
    var x = UInt32(n).bigEndian
    return withUnsafeBytes(of: &x) { Data($0) }
}
let entries = [("icp4","16x16"), ("ic11","16x16@2x"), ("icp5","32x32"), ("ic12","32x32@2x"),
               ("ic07","128x128"), ("ic13","128x128@2x"), ("ic08","256x256"), ("ic14","256x256@2x"),
               ("ic09","512x512"), ("ic10","512x512@2x")]
var chunks = Data()
for (key, size) in entries {
    let bytes = try Data(contentsOf: dir.appendingPathComponent("icon_" + size + ".png"))
    chunks += Data(key.utf8) + number(bytes.count + 8) + bytes
}
let icon = Data("icns".utf8) + number(chunks.count + 8) + chunks
try icon.write(to: URL(fileURLWithPath: CommandLine.arguments[2]), options: .atomic)
