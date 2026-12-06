import EventKit
import ExpoModulesCore

public final class LiFlowEventKitModule: Module {
  private let calendarStore = LiFlowCalendarStore()
  private let queue = DispatchQueue(label: "jp.jphacks.tkb2633.eventkit", qos: .utility)
  private var observer: NSObjectProtocol?
  public func definition() -> ModuleDefinition {
    Name("LiFlowEventKit")
    Events("onStoreChange")
    OnStartObserving { [weak self] in
      guard let self else { return }
      self.observer = NotificationCenter.default.addObserver(forName: .EKEventStoreChanged, object: self.calendarStore.store, queue: .main) { [weak self] _ in
        self?.sendEvent("onStoreChange", [:])
      }
    }
    OnStopObserving {
      if let observer = self.observer { NotificationCenter.default.removeObserver(observer); self.observer = nil }
    }
    AsyncFunction("requestAccess") { () async throws -> Bool in
      if self.calendarStore.fullAccess { return true }
      if #available(iOS 17, *) { return try await self.calendarStore.store.requestFullAccessToEvents() }
      return try await self.calendarStore.store.requestAccess(to: .event)
    }
    AsyncFunction("listCalendars") { try self.calendarStore.calendars() }.runOnQueue(queue)
    AsyncFunction("readPage") { (source: String, id: String, from: Double, to: Double, offset: Int) in
      try self.calendarStore.read(source, id, from, to, offset)
    }.runOnQueue(queue)
    AsyncFunction("resolve") { (source: String, id: String, item: String, external: String) -> [String: Any]? in
      let cal = try self.calendarStore.calendar(source, id)
      guard let event = self.calendarStore.lookup(cal, item, external) else { return nil }
      return try self.calendarStore.snapshot(event)
    }.runOnQueue(queue)
    AsyncFunction("resolveOccurrence") { (source: String, id: String, item: String, external: String, anchor: String, expected: Double) -> [String: Any]? in
      let cal = try self.calendarStore.calendar(source,id)
      guard let event = try self.calendarStore.occurrence(cal,item,external,anchor,expected) else { return nil }
      return try self.calendarStore.snapshot(event)
    }.runOnQueue(queue)
    AsyncFunction("writeOccurrence") { (source: String, id: String, item: String, external: String, anchor: String, expected: Double, version: String, body: String) in
      try self.calendarStore.writeOccurrence(source,id,item,external,anchor,expected,version,body)
    }.runOnQueue(queue)
    AsyncFunction("writeEvent") { (source: String, id: String, item: String, external: String, version: String, marker: String, body: String) in
      try self.calendarStore.write(source, id, item, external, version, marker, body)
    }.runOnQueue(queue)
  }
}
