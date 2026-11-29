import Dispatch
import ExpoModulesCore
import Foundation
import PDFKit

public final class LiFlowPdfInspectionModule: Module {
  private let inspectionQueue = DispatchQueue(label: "liflow.pdf-inspection", qos: .userInitiated)

  public func definition() -> ModuleDefinition {
    Name("LiFlowPdfInspection")

    AsyncFunction("pageCount") { (uri: String) -> Int in
      guard let file = self.cachedPdf(uri), let pdf = PDFDocument(url: file), !pdf.isLocked else {
        return 0
      }
      return pdf.pageCount
    }.runOnQueue(inspectionQueue)

    AsyncFunction("renderPagePreview") { (uri: String, pageNumber: Int) -> Bool in
      guard (1...100).contains(pageNumber), let file = self.cachedPdf(uri),
            file.lastPathComponent.range(of: #"^liflow-manual-[a-f0-9]{64}-[0-9]+-[0-9]+\.pdf$"#,
                                         options: .regularExpression) != nil,
            let pdf = PDFDocument(url: file), !pdf.isLocked, pdf.pageCount <= 100,
            let page = pdf.page(at: pageNumber - 1)?.pageRef else { return false }
      let destination = file.deletingPathExtension().appendingPathExtension("jpg")
      guard !FileManager.default.fileExists(atPath: destination.path) else { return false }
      return PdfPagePreview.write(page, to: destination)
    }.runOnQueue(inspectionQueue)
  }

  private func cachedPdf(_ uri: String) -> URL? {
    guard let url = URL(string: uri), url.isFileURL,
          let cache = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first else { return nil }
    let file = url.standardizedFileURL.resolvingSymlinksInPath()
    let cachePath = cache.standardizedFileURL.resolvingSymlinksInPath().path
    guard file.path.hasPrefix(cachePath + "/"),
          let values = try? file.resourceValues(forKeys: [.isRegularFileKey, .fileSizeKey]),
          values.isRegularFile == true, let size = values.fileSize,
          (32...6 * 1024 * 1024).contains(size) else { return nil }
    return file
  }
}
