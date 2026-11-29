import CoreGraphics
import Foundation
import ImageIO
import UniformTypeIdentifiers

enum PdfPagePreview {
  static func write(_ page: CGPDFPage, to destination: URL) -> Bool {
    let bounds = page.getBoxRect(.cropBox)
    guard bounds.origin.x.isFinite, bounds.origin.y.isFinite,
          bounds.width.isFinite, bounds.height.isFinite, bounds.width > 0, bounds.height > 0 else { return false }
    let rotated = page.rotationAngle % 180 != 0
    let width = rotated ? bounds.height : bounds.width
    let height = rotated ? bounds.width : bounds.height
    let longestSide = max(width, height)
    let pixelsWide = max(1, Int((2400 * (width / longestSide)).rounded()))
    let pixelsHigh = max(1, Int((2400 * (height / longestSide)).rounded()))
    let horizontalScale = CGFloat(pixelsWide) / width
    let verticalScale = CGFloat(pixelsHigh) / height
    let pageSpace = CGRect(x: 0, y: 0, width: width, height: height)
    let transform = page.getDrawingTransform(.cropBox, rect: pageSpace, rotate: 0, preserveAspectRatio: true)
    guard [horizontalScale, verticalScale, transform.a, transform.b, transform.c, transform.d, transform.tx, transform.ty]
      .allSatisfy(\.isFinite) else { return false }
    let canvas = CGRect(x: 0, y: 0, width: pixelsWide, height: pixelsHigh)
    guard let context = CGContext(data: nil, width: pixelsWide, height: pixelsHigh, bitsPerComponent: 8,
                                  bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(),
                                  bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue) else { return false }
    context.setFillColor(CGColor(gray: 1, alpha: 1))
    context.fill(canvas)
    context.scaleBy(x: horizontalScale, y: verticalScale)
    context.concatenate(transform)
    context.drawPDFPage(page)
    guard let image = context.makeImage(),
          let output = CGImageDestinationCreateWithURL(destination as CFURL, UTType.jpeg.identifier as CFString, 1, nil) else { return false }
    CGImageDestinationAddImage(output, image, [kCGImageDestinationLossyCompressionQuality: 0.94] as CFDictionary)
    return CGImageDestinationFinalize(output)
  }
}
