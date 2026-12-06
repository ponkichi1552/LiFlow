import EventKit
import CryptoKit
import Foundation

final class LiFlowCalendarStore {
  let store = EKEventStore()
  var fullAccess: Bool {
    if #available(iOS 17, *) { return EKEventStore.authorizationStatus(for: .event) == .fullAccess }
    return EKEventStore.authorizationStatus(for: .event) == .authorized
  }
  // EventKit uses CalDAV for iCloud and third-party accounts. Titles are labels, not provider credentials.
  private func iCloudSource() -> EKSource? {
    let matches = store.sources.filter {
      $0.sourceType == .calDAV && $0.title.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() == "icloud"
    }
    return matches.count == 1 ? matches.first : nil
  }
  func calendars() throws -> [[String: Any]] {
    guard fullAccess else { throw CalendarFailure.permission }
    guard let source = iCloudSource() else { return [] }
    return store.calendars(for: .event).filter { $0.source.sourceIdentifier == source.sourceIdentifier && !$0.isSubscribed && $0.type == .calDAV }
      .map { ["id": $0.calendarIdentifier, "source": source.sourceIdentifier, "sourceName": source.title, "name": $0.title, "writable": $0.allowsContentModifications] }
  }
  func calendar(_ source: String, _ id: String) throws -> EKCalendar {
    guard fullAccess else { throw CalendarFailure.permission }
    guard iCloudSource()?.sourceIdentifier == source, let item = store.calendar(withIdentifier: id),
          item.source.sourceIdentifier == source, !item.isSubscribed, item.type == .calDAV else { throw CalendarFailure.selection }
    return item
  }
  func snapshot(_ event: EKEvent) throws -> [String: Any] {
    guard let calendar = event.calendar, event.status == .canceled || (event.startDate != nil && event.endDate != nil) else { throw CalendarFailure.invalid }
    let body = event.status == .canceled ? [:] : CalendarWire.body(event)
    let encoded = try JSONSerialization.data(withJSONObject: [body,event.url?.absoluteString ?? "",event.status.rawValue,event.hasAttendees], options: .sortedKeys)
    let version = SHA256.hash(data: encoded).map { String(format: "%02x",$0) }.joined()
    let marker = event.url?.scheme == "liflow-calendar" ? event.url?.host : nil
    return ["item": event.calendarItemIdentifier, "external": event.calendarItemExternalIdentifier ?? "",
            "calendar": calendar.calendarIdentifier, "source": calendar.source.sourceIdentifier,
            "version": version, "body": body, "marker": marker ?? "", "zone": (event.timeZone ?? .current).identifier,
            "cancelled": event.status == .canceled, "writable": event.calendar.allowsContentModifications && !(event.hasAttendees) && (event.isAllDay || event.timeZone != nil)]
  }
  func lookup(_ calendar: EKCalendar, _ item: String, _ external: String) -> EKEvent? {
    func valid(_ candidate: EKEvent) -> Bool {
      candidate.calendar.calendarIdentifier == calendar.calendarIdentifier && (external.isEmpty || candidate.calendarItemExternalIdentifier == external)
    }
    if let event = store.calendarItem(withIdentifier: item) as? EKEvent, valid(event) { return event }
    guard !external.isEmpty else { return nil }
    let candidates = store.calendarItems(withExternalIdentifier: external).compactMap { $0 as? EKEvent }.filter(valid)
    return candidates.count == 1 ? candidates.first : nil
  }
  func read(_ source: String, _ id: String, _ from: Double, _ to: Double, _ offset: Int) throws -> [String: Any] {
    let cal = try calendar(source, id)
    guard from.isFinite, to.isFinite, from < to, to-from <= 731*86400*1000, offset >= 0 else { throw CalendarFailure.invalid }
    let predicate = store.predicateForEvents(withStart: Date(timeIntervalSince1970: from/1000), end: Date(timeIntervalSince1970: to/1000), calendars: [cal])
    let items = store.events(matching: predicate).filter { $0.startDate != nil && $0.endDate != nil }.sorted {
      ($0.startDate, $0.calendarItemIdentifier, $0.occurrenceDate ?? $0.startDate) < ($1.startDate, $1.calendarItemIdentifier, $1.occurrenceDate ?? $1.startDate)
    }
    var result = [[String: Any]]()
    var seen = Set<String>()
    var masters = [String: EKEvent]()
    for event in items.dropFirst(offset).prefix(96) {
      if event.hasRecurrenceRules || event.isDetached {
        let key=event.eventIdentifier ?? event.calendarItemIdentifier
        let candidate = masters[key] ?? event.eventIdentifier.flatMap { store.event(withIdentifier: $0) } ?? lookup(cal,event.calendarItemIdentifier,event.calendarItemExternalIdentifier ?? "")
        guard let master=candidate, master.calendar.calendarIdentifier==cal.calendarIdentifier, !master.isDetached, master.hasRecurrenceRules else { continue }
        masters[key]=master
        if seen.insert(master.calendarItemIdentifier).inserted { result.append(try snapshot(master)) }
        if let original = event.occurrenceDate ?? event.startDate {
          var row = try snapshot(event)
          row["parent"] = master.calendarItemIdentifier
          row["expanded"] = !event.isDetached
          row["anchor"] = CalendarWire.formatter("yyyy-MM-dd", master.timeZone ?? .current).string(from: original)
          result.append(row)
        }
      } else { result.append(try snapshot(event)) }
    }
    _ = try calendar(source, id)
    return ["events": result, "next": offset+96 < items.count ? offset+96 : -1]
  }
  func occurrence(_ cal: EKCalendar, _ item: String, _ external: String, _ anchor: String, _ expected: Double) throws -> EKEvent? {
    guard let master = lookup(cal, item, external), master.hasRecurrenceRules else { return nil }
    let f = CalendarWire.formatter("yyyy-MM-dd", master.timeZone ?? .current)
    guard let date = f.date(from: anchor) else { throw CalendarFailure.invalid }
    var times = [date]
    if expected.isFinite && expected > 0 { times.append(Date(timeIntervalSince1970: expected/1000)) }
    for time in times {
      let range = store.predicateForEvents(withStart: time.addingTimeInterval(-2*86400), end: time.addingTimeInterval(3*86400), calendars: [cal])
      let matches = store.events(matching: range).filter { event in
        guard let original = event.occurrenceDate ?? event.startDate else { return false }
        return (event.calendarItemIdentifier == master.calendarItemIdentifier || event.eventIdentifier == master.eventIdentifier)
          && f.string(from: original) == anchor
      }
      if matches.count == 1 { return matches.first }
      if matches.count > 1 { return nil }
    }
    return nil
  }
  func writeOccurrence(_ source: String, _ id: String, _ item: String, _ external: String, _ anchor: String,
                       _ expected: Double, _ version: String, _ encoded: String) throws -> [String: Any] {
    let cal = try calendar(source,id)
    guard cal.allowsContentModifications, let event = try occurrence(cal,item,external,anchor,expected) else { throw CalendarFailure.changed }
    let prior = try snapshot(event)
    guard prior["version"] as? String == version, prior["writable"] as? Bool == true else { throw CalendarFailure.changed }
    if encoded.isEmpty {
      try store.remove(event, span: .thisEvent, commit: true)
      return ["removed": true]
    }
    guard let data = encoded.data(using: .utf8), let body = try JSONSerialization.jsonObject(with: data) as? [String: Any] else { throw CalendarFailure.invalid }
    try CalendarWire.apply(body,to:event,calendar:cal,occurrence:true)
    try store.save(event,span:.thisEvent,commit:true)
    return try snapshot(event)
  }
  func write(_ source: String, _ id: String, _ item: String, _ external: String, _ version: String,
             _ marker: String, _ encoded: String) throws -> [String: Any] {
    let cal = try calendar(source, id)
    guard cal.allowsContentModifications else { throw CalendarFailure.selection }
    let deleting = encoded.isEmpty
    let event: EKEvent
    if item.isEmpty {
      guard !deleting, version.isEmpty, marker.range(of: "^[ps]-[a-f0-9]{64}$", options: .regularExpression) != nil else { throw CalendarFailure.invalid }
      event = EKEvent(eventStore: store)
      event.url = URL(string: "liflow-calendar://" + marker)
    } else {
      guard let refreshed = lookup(cal, item, external), !refreshed.isDetached else { throw CalendarFailure.changed }
      let actual = try snapshot(refreshed)
      guard (marker.isEmpty || actual["marker"] as? String == marker), actual["version"] as? String == version, actual["writable"] as? Bool == true, refreshed.status != .canceled else { throw CalendarFailure.changed }
      event = refreshed
    }
    let span: EKSpan = event.hasRecurrenceRules ? .futureEvents : .thisEvent
    if deleting {
      try store.remove(event, span: span, commit: true)
      return ["removed": true]
    }
    guard let data = encoded.data(using: .utf8), let body = try JSONSerialization.jsonObject(with: data) as? [String: Any] else { throw CalendarFailure.invalid }
    try CalendarWire.apply(body, to: event, calendar: cal)
    try store.save(event, span: span, commit: true)
    return try snapshot(event)
  }
}
