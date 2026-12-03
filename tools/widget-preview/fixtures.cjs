const sizes = {
  small: { label: '小', ios: [158, 158], android: [150, 107], family: 'systemSmall', format: 'DATE' },
  medium: { label: '中', ios: [338, 158], android: [284, 158], family: 'systemMedium', format: 'LIST' },
  large: { label: '大', ios: [338, 354], android: [284, 310], family: 'systemLarge', format: 'TIMELINE' },
};

const chores = [
  { id: 'sink', name: 'キッチンのシンク掃除', estimatedMinutes: 10, completed: false },
  { id: 'laundry', name: 'タオルケットの洗濯', estimatedMinutes: 20, completed: false },
  { id: 'floor', name: 'リビングの床掃除', estimatedMinutes: 15, completed: false },
  { id: 'bins', name: '資源ごみをまとめる', estimatedMinutes: 5, completed: false },
  { id: 'bath', name: '浴室の排水口掃除', estimatedMinutes: 10, completed: false },
  { id: 'fridge', name: '冷蔵庫の棚を拭く', estimatedMinutes: 10, completed: false },
  { id: 'entry', name: '玄関の床掃除', estimatedMinutes: 5, completed: false },
  { id: 'fan', name: '換気扇のフィルター掃除', estimatedMinutes: 15, completed: false },
  { id: 'tray', name: '電子レンジの皿を洗う', estimatedMinutes: 10, completed: false },
  { id: 'bedding', name: 'シーツを交換する', estimatedMinutes: 10, completed: false },
];
const choreSample = { chores: [...chores, { id: 'cleared', name: 'テーブルを拭く', completed: true }],
  remainingCount: 0, pendingCount: chores.length, pendingWidgetCompletionIds: [], updatedAt: '' };
const emptyChores = { ...choreSample, chores: [], pendingCount: 0 };
const upcomingChore = { ...choreSample, chores: choreSample.chores.map(chore => ({ ...chore, completed: true })), pendingCount: 0,
  upcomingChore: { dateLabel: '12月5日（土）', heading: '12月5日の家事', name: '衣類・タオルの洗濯', estimatedMinutes: 15 } };

const blue = {
  light: { backgroundColor: '#E2EFF9', foregroundColor: '#1A4664', accent: '#3386BA' },
  dark: { backgroundColor: '#203A51', foregroundColor: '#C7E6FC', accent: '#6BBBE8' },
};
const violet = {
  light: { backgroundColor: '#F0E7F8', foregroundColor: '#53396A', accent: '#9662B9' },
  dark: { backgroundColor: '#3A2B4D', foregroundColor: '#E7D2F5', accent: '#C39BE3' },
};
const allDay = { title: '資料の提出', time: '終日', colors: violet };
const timed = [
  { title: '買い出し', time: '9:00', endTime: '10:00', start: 540, end: 600, colors: blue, lane: 0, split: false },
  { title: '図書館', time: '11:00', endTime: '12:00', start: 660, end: 720, colors: violet, lane: 0, split: false },
  { title: '宅配の受け取り', time: '14:00', endTime: '15:00', start: 840, end: 900, colors: blue, lane: 0, split: false },
  { title: '薬局で処方薬を受け取る', time: '15:30', endTime: '16:30', start: 930, end: 990, colors: violet, lane: 0, split: false },
  { title: '夕方の打ち合わせ', time: '17:00', endTime: '18:00', start: 1020, end: 1080, colors: blue, lane: 0, split: false },
];
const rows = [allDay, ...timed];
const emptyCalendar = { date: '2026-12-03', dateLabel: '12月3日（木）', rows: [], count: 0, remaining: 0, nextRemaining: 0 };
const calendarSample = {
  ...emptyCalendar, rows: rows.slice(0, 4), compactRows: timed.slice(0, 3), largeRows: rows, count: rows.length,
  remaining: rows.length - 4, nextRemaining: rows.length - 3,
  day: { start: 480, end: 1080, allDay, allDayCount: 1, timed, hidden: 0, agenda: { rows, count: rows.length } },
};
const endedCalendar = { ...emptyCalendar, hadEvents: true, compactRows: [], largeRows: rows, day: calendarSample.day };

const busyTimed = Array.from({ length: 12 }, (_, index) => {
  const hour = 8 + Math.floor(index / 2);
  return { title: `確認の予定${index + 1}`, time: `${hour}:00`, endTime: `${hour}:30`,
    colors: index % 2 ? violet : blue, start: hour * 60, end: hour * 60 + 30, lane: index % 2, split: true };
});
const busyRows = [allDay, { title: '来週の提出書類を市役所の窓口に届ける', time: '終日', colors: blue }, ...busyTimed];
const busyCalendar = {
  ...calendarSample, rows: busyRows.slice(0, 4), compactRows: busyRows.slice(2, 5),
  largeRows: busyRows.slice(0, 8), count: busyRows.length, remaining: busyRows.length - 4, nextRemaining: busyRows.length - 3,
  day: { start: 480, end: 840, allDay, allDayCount: 2, timed: busyTimed, hidden: 0,
    agenda: { rows: busyRows.slice(0, 12), count: busyRows.length } },
};

module.exports = {
  sizes,
  samples: {
    chores: { sample: choreSample, upcoming: upcomingChore, empty: emptyChores },
    calendar: { sample: calendarSample, busy: busyCalendar, ended: endedCalendar, empty: emptyCalendar },
  },
};
