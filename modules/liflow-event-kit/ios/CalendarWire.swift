import EventKit
import Foundation

enum CalendarFailure: LocalizedError {
  case permission, selection, changed, invalid
  var errorDescription: String? {
    switch self {
    case .permission: return "iPhoneの設定でカレンダーのフルアクセスを許可してください。"
    case .selection: return "選択したカレンダーを確認してください。"
    case .changed: return "予定が変わりました。もう一度読み込みます。"
    case .invalid: return "元の予定を保持しました。Appleカレンダーで確認してください。"
    }
  }
}

enum CalendarWire {
  static let weekdays = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"]
  static func formatter(_ format: String, _ zone: TimeZone) -> DateFormatter {
    let key="LiFlow.calendar.formatter."+format+"."+zone.identifier
    if let cached=Thread.current.threadDictionary[key] as? DateFormatter { return cached }
    let f = DateFormatter()
    f.locale = Locale(identifier: "en_US_POSIX")
    f.calendar = Calendar(identifier: .gregorian)
    f.timeZone = zone
    f.dateFormat = format
    Thread.current.threadDictionary[key]=f
    return f
  }
  static let utc = TimeZone(secondsFromGMT: 0)!
  static func rule(_ rule: EKRecurrenceRule, allDay: Bool, zone: TimeZone) -> String {
    let names: [EKRecurrenceFrequency: String] = [.daily: "DAILY", .weekly: "WEEKLY", .monthly: "MONTHLY", .yearly: "YEARLY"]
    var parts = ["FREQ=" + (names[rule.frequency] ?? "UNKNOWN"), "INTERVAL=\(rule.interval)"]
    if let days = rule.daysOfTheWeek, !days.isEmpty {
      parts.append("BYDAY=" + days.map { ($0.weekNumber == 0 ? "" : String($0.weekNumber)) + weekdays[$0.dayOfTheWeek.rawValue - 1] }.joined(separator: ","))
    }
    for (key, values) in [("BYMONTHDAY", rule.daysOfTheMonth), ("BYMONTH", rule.monthsOfTheYear), ("BYWEEKNO", rule.weeksOfTheYear), ("BYYEARDAY", rule.daysOfTheYear), ("BYSETPOS", rule.setPositions)] {
      if let values, !values.isEmpty { parts.append(key + "=" + values.map(\.stringValue).joined(separator: ",")) }
    }
    if (1...7).contains(rule.firstDayOfTheWeek) {
      let days = Set((rule.daysOfTheWeek ?? []).map(\.dayOfTheWeek))
      let sameWeek = rule.firstDayOfTheWeek == 2 && (!days.contains(.sunday) || days.count == 1)
      parts.append("WKST=" + (sameWeek ? "SU" : weekdays[rule.firstDayOfTheWeek - 1]))
    }
    if let end = rule.recurrenceEnd {
      if let date = end.endDate {
        parts.append("UNTIL=" + formatter(allDay ? "yyyyMMdd" : "yyyyMMdd'T'HHmmss'Z'", allDay ? zone : utc).string(from: date))
      } else { parts.append("COUNT=\(end.occurrenceCount)") }
    }
    return "RRULE:" + parts.joined(separator: ";")
  }
  static func parsedRule(_ line: String, zone: TimeZone) throws -> EKRecurrenceRule {
    guard line.hasPrefix("RRULE:") else { throw CalendarFailure.invalid }
    var fields = [String: String]()
    for part in line.dropFirst(6).split(separator: ";") {
      let pair = part.split(separator: "=", maxSplits: 1).map(String.init)
      guard pair.count == 2, fields[pair[0]] == nil else { throw CalendarFailure.invalid }
      fields[pair[0]] = pair[1]
    }
    let allowed: Set<String> = ["FREQ","INTERVAL","BYDAY","BYMONTHDAY","UNTIL","WKST"]
    let frequencies: [String: EKRecurrenceFrequency] = ["DAILY": .daily,"WEEKLY": .weekly,"MONTHLY": .monthly,"YEARLY": .yearly]
    guard Set(fields.keys).isSubset(of: allowed), let frequency = frequencies[fields["FREQ"] ?? ""],
          let interval = Int(fields["INTERVAL"] ?? "1"), (1...999).contains(interval) else { throw CalendarFailure.invalid }
    // EventKit exposes the week start only as a getter. An interval spanning multiple
    // weeks cannot be safely exported with an explicit Sunday week start.
    if frequency == .weekly && interval > 1 && fields["WKST"] == "SU", let days = fields["BYDAY"]?.split(separator: ","),
       days.count > 1 && days.contains("SU") { throw CalendarFailure.invalid }
    let days = try fields["BYDAY"]?.split(separator: ",").map { item -> EKRecurrenceDayOfWeek in
      guard let index = weekdays.firstIndex(of: String(item.suffix(2))), let day = EKWeekday(rawValue: index+1) else { throw CalendarFailure.invalid }
      let prefix = item.dropLast(2)
      guard prefix.isEmpty || Int(prefix).map({ [-1,1,2,3,4,5].contains($0) }) == true else { throw CalendarFailure.invalid }
      return EKRecurrenceDayOfWeek(day, weekNumber: Int(prefix) ?? 0)
    }
    let dates = try fields["BYMONTHDAY"]?.split(separator: ",").map { item -> NSNumber in
      guard let day = Int(item), (1...31).contains(day) else { throw CalendarFailure.invalid }
      return NSNumber(value: day)
    }
    var end: EKRecurrenceEnd?
    if let value = fields["UNTIL"] {
      guard let date = formatter(value.count == 8 ? "yyyyMMdd" : "yyyyMMdd'T'HHmmss'Z'", value.count == 8 ? zone : utc).date(from: value) else { throw CalendarFailure.invalid }
      end = EKRecurrenceEnd(end: date)
    }
    return EKRecurrenceRule(recurrenceWith: frequency, interval: interval, daysOfTheWeek: days, daysOfTheMonth: dates, monthsOfTheYear: nil, weeksOfTheYear: nil, daysOfTheYear: nil, setPositions: nil, end: end)
  }
  static func body(_ event: EKEvent) -> [String: Any] {
    let zone = event.timeZone ?? TimeZone.current
    let format = formatter(event.isAllDay ? "yyyy-MM-dd" : "yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", event.isAllDay ? zone : utc)
    func clock(_ date: Date) -> [String: String] {
      event.isAllDay ? ["date": format.string(from: date)] : ["dateTime": format.string(from: date), "timeZone": zone.identifier]
    }
    return ["summary": event.title ?? "", "location": event.location ?? "", "description": event.notes ?? "",
            "start": clock(event.startDate), "end": clock(event.endDate),
            "recurrence": (event.recurrenceRules ?? []).map { rule($0, allDay: event.isAllDay, zone: zone) }]
  }
  static func apply(_ body: [String: Any], to event: EKEvent, calendar: EKCalendar, occurrence: Bool = false) throws {
    guard let start = body["start"] as? [String: String], let end = body["end"] as? [String: String],
          let title = body["summary"] as? String else { throw CalendarFailure.invalid }
    let allDay = start["date"] != nil
    let zone = allDay ? TimeZone.current : start["timeZone"].flatMap(TimeZone.init(identifier:))
    guard let zone else { throw CalendarFailure.invalid }
    let format = formatter(allDay ? "yyyy-MM-dd" : "yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", allDay ? zone : utc)
    let key = allDay ? "date" : "dateTime"
    guard let from = start[key].flatMap(format.date(from:)), let to = end[key].flatMap(format.date(from:)), from < to else { throw CalendarFailure.invalid }
    let rules = try (body["recurrence"] as? [String] ?? []).map { try parsedRule($0, zone: zone) }
    event.calendar = calendar
    event.isAllDay = allDay
    event.timeZone = allDay ? nil : zone
    event.startDate = from
    event.endDate = to
    event.title = title
    event.notes = body["description"] as? String
    event.location = body["location"] as? String
    if !occurrence { event.recurrenceRules = rules.isEmpty ? nil : rules }
  }
}
