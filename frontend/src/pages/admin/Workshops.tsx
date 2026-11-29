import { confirmAction } from '@/services/dialog';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  BlockStates,
  FilterPills,
  MeterBar,
  Modal,
  PageHeader,
  Panel,
  Pill,
  StatCard,
  StatGrid,
  TableStates,
  Pagination,
  SearchBox,
  Toolbar,
  type FilterOption,
  type LoadState,
} from '@/components/admin/ui';
import { API } from '@/services/api';
import { formatWorkshopLocation, formatWorkshopWhen } from '@/types/workshop';
import { showToast } from '@/services/toast';
import { AdminIcon } from '@/components/icons/AdminIcon';
import { usePagedList } from '@/components/admin/usePagedList';
import {
  AGE_PRESETS,
  CAPACITY_PRESETS,
  ComboField,
  MoneyInput,
  PresetChips,
  WORKSHOP_PRICE_PRESETS,
} from '@/components/admin/fields';
import { WorkshopStaffPicker, type StaffOption, type StaffRef } from './WorkshopStaffPicker';
import { Stars } from '@/components/reviews/Stars';
import { mapsLink } from '@/components/PlaceMap';
import './Workshops.css';

interface WorkshopRow {
  id: string;
  title: string;
  description?: string | null;
  imageUrl?: string | null;
  dateTime: string;
  endTime?: string | null;
  location: string;
  address?: string | null;
  ageRange?: string | null;
  price: number;
  status: string;
  capacity: number;
  /** Seats booked, counted in children rather than rows. */
  registrations: number;
  bookingCount: number;
  /** Bookings still on (one family each), and what they paid and did. */
  families?: number;
  paidSeats?: number;
  paidAmount?: number;
  unpaidSeats?: number;
  unpaidAmount?: number;
  freeSeats?: number;
  onlineSeats?: number;
  onsiteSeats?: number;
  checkedInFamilies?: number;
  attendedSeats?: number;
  cancelledFamilies?: number;
  cancelledSeats?: number;
  pctFull: number;
  upcoming: boolean;
  /** Started already; with `upcoming` still true, it is running now. */
  started?: boolean;
  staff?: StaffRef[];
  /** Published, still to come, and nobody able to run it. */
  needsStaff?: boolean;
  /** What the families who were there thought; null until someone reviews. */
  rating?: { average: number; count: number } | null;
}

interface LocationRow {
  location: string;
  workshopCount: number;
  totalCapacity?: number;
  totalRegistrations: number;
  attendedSeats?: number;
  paidAmount?: number;
}

interface Registration {
  id: string;
  createdAt: string;
  guestName?: string | null;
  guestPhone?: string | null;
  guestEmail?: string | null;
  childAge?: string | null;
  childCount: number;
  note?: string | null;
  status: 'pending' | 'confirmed' | 'cancelled';
  paymentMethod: 'online' | 'onsite';
  amount: number;
  paidAt?: string | null;
  /** Staff marked the family in at the door; attendedCount is who came. */
  checkedInAt?: string | null;
  attendedCount?: number | null;
  user?: { name?: string; email?: string } | null;
}

interface Stats {
  workshops: WorkshopRow[];
  byLocation: LocationRow[];
  totals: {
    workshopCount?: number;
    liveCount?: number;
    upcomingCount?: number;
    pastCount?: number;
    cancelledCount?: number;
    draftCount?: number;
    totalCapacity?: number;
    totalRegistrations?: number;
    totalFamilies?: number;
    attendedSeats?: number;
    pastBookedSeats?: number;
    attendanceRate?: number;
    paidAmount?: number;
    unpaidAmount?: number;
    rating?: { average: number; count: number } | null;
  };
}

const money = (n: number) => `${(n || 0).toLocaleString('vi-VN')}đ`;
/** "3,75 tr" / "850k" — the same amount, short enough for a narrow tile. */
const shortMoney = (n: number) =>
  n >= 1_000_000
    ? `${(n / 1_000_000).toLocaleString('vi-VN', { maximumFractionDigits: 2 })} tr`
    : n >= 1000 ? `${Math.round(n / 1000)}k` : money(n);
const WEEKDAY_LONG = ['Chủ nhật', 'Thứ Hai', 'Thứ Ba', 'Thứ Tư', 'Thứ Năm', 'Thứ Sáu', 'Thứ Bảy'];

/** "còn 3 ngày", "hôm nay", "12 ngày trước" — how far the session is from now. */
function fromNow(iso: string) {
  const day = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const diff = Math.round((day(new Date(iso)) - day(new Date())) / 86_400_000);
  if (diff === 0) return 'hôm nay';
  if (diff === 1) return 'ngày mai';
  if (diff === -1) return 'hôm qua';
  return diff > 0 ? `còn ${diff} ngày` : `${-diff} ngày trước`;
}

/** "2 giờ", "1,5 giờ" — the session's length, when the end is known. */
function lengthOf(w: Pick<WorkshopRow, 'dateTime' | 'endTime'>) {
  if (!w.endTime) return '';
  const minutes = Math.round((new Date(w.endTime).getTime() - new Date(w.dateTime).getTime()) / 60_000);
  return minutes > 0 ? durationLabel(minutes) : '';
}

/**
 * Which case a session is in, and what that case means for the people
 * running it. The stored status only says published/draft/cancelled; the
 * clock and the bookings decide the rest.
 */
function caseOf(w: WorkshopRow): { key: string; label: string; tone: string; note: string } {
  const left = Math.max(0, w.capacity - w.registrations);
  if (w.status === 'cancelled') {
    return { key: 'cancelled', label: 'Đã huỷ', tone: 'rose', note: w.cancelledFamilies ? `${w.cancelledFamilies} lượt đăng ký đã huỷ theo` : 'Không nhận đăng ký' };
  }
  if (w.status === 'draft') {
    return w.upcoming
      ? { key: 'draft', label: 'Bản nháp', tone: 'amber', note: 'Khách chưa thấy buổi này' }
      : { key: 'draft-past', label: 'Nháp · đã qua ngày', tone: 'grey', note: 'Chưa từng mở cho khách' };
  }
  if (!w.upcoming) {
    const came = w.attendedSeats || 0;
    return {
      key: 'ended',
      label: 'Đã kết thúc',
      tone: 'grey',
      note: w.registrations ? `${came}/${w.registrations} bé có mặt` : 'Không có ai đăng ký',
    };
  }
  if (w.started) return { key: 'running', label: 'Đang diễn ra', tone: 'blue', note: `${w.attendedSeats || 0}/${w.registrations} bé đã điểm danh` };
  if (w.registrations >= w.capacity) return { key: 'full', label: 'Kín chỗ', tone: 'orange', note: 'Đã đủ bé, không nhận thêm' };
  if (w.registrations === 0) return { key: 'empty', label: 'Chưa có ai đăng ký', tone: 'amber', note: `Còn trống cả ${w.capacity} chỗ` };
  return { key: 'open', label: 'Đang mở đăng ký', tone: 'green', note: `Còn ${left} chỗ trống` };
}

/** Whether a booking's family came, as the door list shows it. */
function attendanceOf(r: Registration, ended: boolean): { label: string; tone: string } | null {
  if (r.status === 'cancelled') return null;
  if (r.checkedInAt) {
    const came = r.attendedCount ?? r.childCount;
    const at = new Date(r.checkedInAt);
    return {
      label: `Đã đến · ${came}${came < r.childCount ? `/${r.childCount}` : ''} bé · ${at.getHours()}:${String(at.getMinutes()).padStart(2, '0')}`,
      tone: 'green',
    };
  }
  return ended ? { label: 'Vắng', tone: 'rose' } : { label: 'Chưa điểm danh', tone: 'grey' };
}

/** Green under 60% full, amber to 90%, rose above — a quick capacity read. */
function fillTone(pct: number) {
  if (pct >= 90) return 'rose';
  if (pct >= 60) return 'orange';
  return 'green';
}

/**
 * `<input type="datetime-local">` speaks local wall-clock time with no zone, so
 * convert through the local offset in both directions. Handing the raw ISO
 * string to the input would shift every workshop by the UTC offset.
 */
function toLocalInput(iso: string) {
  const date = new Date(iso);
  const offsetMs = date.getTimezoneOffset() * 60_000;
  return new Date(date.getTime() - offsetMs).toISOString().slice(0, 16);
}

function fromLocalInput(value: string) {
  return new Date(value).toISOString();
}

/* ── When: a day, a start time, a length ─────────────────────────────────
   Two datetime pickers meant opening a calendar and a clock twice for one
   morning session, and the end had to be worked out by hand. Sessions are
   weekend mornings or afternoons of a couple of hours, so the common answers
   are one tap each; the boxes stay for anything else. Values are still the
   "YYYY-MM-DDTHH:mm" local strings the form saves. */

const pad2 = (n: number) => String(n).padStart(2, '0');
const localDate = (d: Date) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
const localValue = (d: Date) => `${localDate(d)}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
const WEEKDAY_SHORT = ['CN', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7'];

const START_TIMES = ['08:00', '09:00', '14:00', '15:00'];
const DURATIONS = [60, 90, 120, 150, 180];
const durationLabel = (m: number) => `${(m / 60).toLocaleString('vi-VN')} giờ`;

/** The next three weekend days, the days sessions are held. */
function nextWeekendDays() {
  const out: Date[] = [];
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  while (out.length < 3) {
    d.setDate(d.getDate() + 1);
    if (d.getDay() === 6 || d.getDay() === 0) out.push(new Date(d));
  }
  return out;
}

function WhenFields({ start, end, onChange, startsInPast }: {
  start: string;
  end: string;
  onChange: (next: { dateTime: string; endTime: string }) => void;
  startsInPast: boolean;
}) {
  const date = start.slice(0, 10);
  const time = start.slice(11, 16);
  const minutes = start && end ? Math.round((new Date(end).getTime() - new Date(start).getTime()) / 60_000) : null;
  const preset = minutes !== null && DURATIONS.includes(minutes);
  const [customEnd, setCustomEnd] = useState(minutes !== null && !preset);
  const weekend = useMemo(nextWeekendDays, []);

  /** A new start keeps the session's length, so the end moves with it. */
  function setStart(nextDate: string, nextTime: string) {
    if (!nextDate) return onChange({ dateTime: '', endTime: end });
    const dateTime = `${nextDate}T${nextTime || '09:00'}`;
    const endTime = minutes !== null && minutes > 0
      ? localValue(new Date(new Date(dateTime).getTime() + minutes * 60_000))
      : end;
    onChange({ dateTime, endTime });
  }

  function setLength(m: number | null) {
    setCustomEnd(false);
    if (m === null || !start) return onChange({ dateTime: start, endTime: '' });
    onChange({ dateTime: start, endTime: localValue(new Date(new Date(start).getTime() + m * 60_000)) });
  }

  const summary = start
    ? formatWorkshopWhen({ dateTime: fromLocalInput(start), endTime: end ? fromLocalInput(end) : null })
    : '';

  return (
    <div className="ws-when">
      <div className="field-grid">
        <div className="field">
          <span className="field-label">Ngày diễn ra <span className="req">*</span></span>
          <input className="form-input" type="date" value={date} onChange={(e) => setStart(e.target.value, time)} />
          <div className="preset-chips">
            {weekend.map((d) => {
              const value = localDate(d);
              return (
                <button key={value} type="button" className={`preset-chip${date === value ? ' active' : ''}`} onClick={() => setStart(value, time)}>
                  {WEEKDAY_SHORT[d.getDay()]} {d.getDate()}/{d.getMonth() + 1}
                </button>
              );
            })}
          </div>
        </div>

        <div className="field">
          <span className="field-label">Giờ bắt đầu <span className="req">*</span></span>
          <input className="form-input" type="time" step={900} value={time} disabled={!date}
            onChange={(e) => setStart(date, e.target.value)} />
          <div className="preset-chips">
            {START_TIMES.map((t) => (
              <button key={t} type="button" disabled={!date} className={`preset-chip${time === t ? ' active' : ''}`} onClick={() => setStart(date, t)}>
                {t.replace(/^0/, '')}
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="field">
        <span className="field-label">Thời lượng</span>
        <div className="preset-chips">
          {DURATIONS.map((m) => (
            <button key={m} type="button" disabled={!start} className={`preset-chip${!customEnd && minutes === m ? ' active' : ''}`} onClick={() => setLength(m)}>
              {durationLabel(m)}
            </button>
          ))}
          <button type="button" disabled={!start} className={`preset-chip${customEnd ? ' active' : ''}`} onClick={() => setCustomEnd(true)}>
            Giờ khác
          </button>
          <button type="button" disabled={!start} className={`preset-chip${!customEnd && !end ? ' active' : ''}`} onClick={() => setLength(null)}>
            Chưa chốt
          </button>
        </div>
        {customEnd && (
          <label className="ws-when-end">
            <span>Kết thúc lúc</span>
            <input className="form-input" type="time" step={900} value={end.slice(11, 16)}
              onChange={(e) => onChange({ dateTime: start, endTime: e.target.value ? `${date}T${e.target.value}` : '' })} />
          </label>
        )}
      </div>

      <p className={`ws-when-summary${startsInPast ? ' warn' : ''}`}>
        <AdminIcon name="calendar" size={15} />
        {startsInPast
          ? 'Thời gian này đã qua — buổi sẽ không hiện cho khách.'
          : summary || 'Chọn ngày và giờ bắt đầu'}
        {!startsInPast && summary && !end ? ' · chưa chốt giờ tan' : ''}
      </p>
    </div>
  );
}

const EMPTY_FORM = {
  title: '',
  description: '',
  imageUrl: '',
  dateTime: '',
  endTime: '',
  capacity: '12',
  location: '',
  ageRange: '',
  price: '0',
  status: 'published',
};

const WS_STATUS_CHOICES = [
  { value: 'published', label: 'Đang mở đăng ký', hint: 'Hiện trên trang Workshop, khách đăng ký được' },
  { value: 'draft', label: 'Bản nháp', hint: 'Chỉ nhân viên thấy, khách không thấy' },
  { value: 'cancelled', label: 'Đã huỷ', hint: 'Ngừng nhận đăng ký, giữ lại lịch sử' },
];

/**
 * A booking's state is its payment state.
 *
 * There used to be a separate pending/confirmed flag with a ✓ button for staff
 * to press. It said nothing payment did not already say: an online booking is
 * confirmed the moment the transfer lands, and ticking an unpaid one guarantees
 * nothing. Two flags for one fact only creates rows that disagree.
 */
function bookingState(r: { status: string; paidAt?: string | null; amount: number }) {
  if (r.status === 'cancelled') return { label: 'Đã huỷ', tone: 'grey' };
  if (r.paidAt) return { label: 'Đã thanh toán', tone: 'green' };
  if (r.amount === 0) return { label: 'Miễn phí', tone: 'blue' };
  return { label: 'Chưa thanh toán', tone: 'amber' };
}

/**
 * One session as a card: when and where, which case it is in, and four
 * numbers — seats, money, who came, revenue. The table it replaces put a
 * session's state in a pill and left the reader to work out the rest from a
 * "0/12" and a date.
 */
function WorkshopCard({ w, onDetail, onEdit, onRemove }: {
  w: WorkshopRow;
  onDetail: () => void;
  onEdit: () => void;
  onRemove: () => void;
}) {
  const c = caseOf(w);
  const start = new Date(w.dateTime);
  const end = w.endTime ? new Date(w.endTime) : null;
  const hm = (d: Date) => `${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`;
  const ended = !w.upcoming && w.status === 'published';
  const live = w.status === 'published';
  const came = w.attendedSeats || 0;
  const absent = Math.max(0, w.registrations - came);
  const expected = (w.paidAmount || 0) + (w.unpaidAmount || 0);

  return (
    <article className={`wsc is-${c.key}`}>
      <div className="wsc-date" aria-hidden="true">
        <span>{WEEKDAY_SHORT[start.getDay()]}</span>
        <b>{start.getDate()}</b>
        <span>Th{start.getMonth() + 1}</span>
      </div>

      <div className="wsc-cover">
        {w.imageUrl ? <img src={w.imageUrl} alt="" /> : <AdminIcon name="workshop" size={22} />}
      </div>

      <div className="wsc-main">
        <div className="wsc-pills">
          <Pill tone={c.tone}>{c.label}</Pill>
          {w.needsStaff && <Pill tone="amber">Chưa có người trực</Pill>}
          {live && w.upcoming && !w.started && (w.unpaidSeats || 0) > 0 && (
            <Pill tone="amber">{w.unpaidSeats} bé chưa thanh toán</Pill>
          )}
        </div>
        <h3 className="wsc-title">{w.title}</h3>
        <p className="wsc-when">
          <AdminIcon name="calendar" size={14} />
          <span>
            {WEEKDAY_LONG[start.getDay()]}, {start.toLocaleDateString('vi-VN')} · {hm(start)}{end ? ` – ${hm(end)}` : ''}
            {lengthOf(w) && <em> ({lengthOf(w)})</em>}
            <em className="wsc-rel"> · {fromNow(w.dateTime)}</em>
          </span>
        </p>
        <p className="wsc-where">
          <AdminIcon name="pin" size={14} />
          <span>{formatWorkshopLocation(w)}</span>
        </p>
        <p className="wsc-tags">
          {w.ageRange && <span>{w.ageRange}</span>}
          <span>{w.price > 0 ? `${money(w.price)}/bé` : 'Miễn phí'}</span>
          <span>{w.capacity} chỗ</span>
        </p>
        {(w.staff?.length ?? 0) > 0 && (
          <p className="ws-row-staff">
            <AdminIcon name="users" size={13} />
            <span>
              Người trực:{' '}
              {w.staff!.map((s, i) => (
                <span key={s.id} className={s.active ? '' : 'is-gone'}>
                  {i > 0 && ', '}
                  {s.name}
                  {!s.active && ' (ngưng hoạt động)'}
                </span>
              ))}
            </span>
          </p>
        )}
      </div>

      <dl className="wsc-facts">
        <div>
          <dt>Đăng ký</dt>
          <dd>
            <b>{w.registrations}</b>/{w.capacity} bé
          </dd>
          <MeterBar value={w.registrations} max={Math.max(1, w.capacity)} tone={fillTone(w.pctFull)} />
          <span className="wsc-sub">
            {w.families || 0} gia đình · {Math.round(w.pctFull)}% lấp đầy
            {w.cancelledFamilies ? ` · ${w.cancelledFamilies} huỷ` : ''}
          </span>
        </div>
        <div>
          <dt>Thanh toán</dt>
          <dd>
            <b>{w.paidSeats || 0}</b> bé đã trả
          </dd>
          <span className="wsc-sub">
            {(w.unpaidSeats || 0) > 0 ? `${w.unpaidSeats} bé trả tại lớp` : w.registrations ? 'Không còn ai nợ' : '—'}
            {(w.freeSeats || 0) > 0 && w.price > 0 ? ` · ${w.freeSeats} bé miễn phí` : ''}
          </span>
        </div>
        <div>
          <dt>{ended || w.started ? 'Điểm danh' : 'Còn trống'}</dt>
          {ended || w.started ? (
            <>
              <dd>
                <b>{came}</b>/{w.registrations} bé có mặt
              </dd>
              <span className="wsc-sub">
                {ended ? (absent ? `${absent} bé vắng` : w.registrations ? 'Đủ mặt' : '—') : `${w.checkedInFamilies || 0}/${w.families || 0} gia đình đã vào`}
              </span>
            </>
          ) : (
            <>
              <dd>
                <b>{Math.max(0, w.capacity - w.registrations)}</b> chỗ
              </dd>
              <span className="wsc-sub">{live ? fromNow(w.dateTime) : 'Không nhận đăng ký'}</span>
            </>
          )}
        </div>
        <div>
          <dt>Doanh thu</dt>
          <dd className="wsc-money">{money(w.paidAmount || 0)}</dd>
          <span className="wsc-sub">
            {(w.unpaidAmount || 0) > 0 ? `chờ thu ${money(w.unpaidAmount || 0)} · dự kiến ${money(expected)}` : w.paidAmount ? 'Đã thu đủ' : '—'}
          </span>
        </div>
      </dl>

      <div className="wsc-foot">
        <span className="wsc-note">{c.note}</span>
        {w.rating && (
          <Link
            to={`/admin/reviews?type=workshop&workshopId=${w.id}`}
            className="ws-row-rating"
            title="Xem đánh giá của phụ huynh về buổi này"
          >
            <Stars value={w.rating.average} size={12} />
            <b>{w.rating.average.toLocaleString('vi-VN', { minimumFractionDigits: 1 })}</b>
            <span>· {w.rating.count} đánh giá</span>
          </Link>
        )}
        <span className="wsc-actions">
          <button className="act-btn act-edit" onClick={onDetail}>
            Chi tiết & danh sách
          </button>
          {w.upcoming && (
            <button className="act-btn act-edit" onClick={onEdit}>
              Sửa
            </button>
          )}
          <button className="act-btn act-del" onClick={onRemove}>
            Xoá
          </button>
        </span>
      </div>
    </article>
  );
}

type Filter = '' | 'upcoming' | 'past' | 'unstaffed';

export default function Workshops() {
  const [stats, setStats] = useState<Stats | null>(null);
  const [statsError, setStatsError] = useState('');
  const [filter, setFilter] = useState<Filter>('');
  const [search, setSearch] = useState('');

  // Two sources on purpose. The table is one page of rows that match the
  // filter; the tiles and the per-location breakdown are totals over every
  // workshop, and a headline that counted only the page would be a lie.
  const {
    items: visible,
    state,
    error,
    page,
    pages,
    total,
    counts,
    setPage,
    reload: reloadList,
  } = usePagedList<WorkshopRow>(
    (params) => API.admin.workshops.list(params),
    'workshops',
    { when: filter, search: search.trim() },
    { errorText: 'Không tải được workshop.' },
  );

  const [editorOpen, setEditorOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState(EMPTY_FORM);
  const [formError, setFormError] = useState('');
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);

  // Who runs it. Kept apart from `form`, whose fields are all strings.
  const [staffIds, setStaffIds] = useState<string[]>([]);
  // Put on it before, and no longer able to run it: saving takes them off.
  const [droppedStaff, setDroppedStaff] = useState<StaffRef[]>([]);
  const [staffOptions, setStaffOptions] = useState<StaffOption[] | null>(null);
  const [staffError, setStaffError] = useState('');

  const [viewing, setViewing] = useState<WorkshopRow | null>(null);
  const [registrations, setRegistrations] = useState<Registration[]>([]);
  const [regState, setRegState] = useState<LoadState>('loading');
  const [regError, setRegError] = useState('');

  const loadStats = useCallback(() => {
    API.admin.workshops
      .stats()
      .then((data: any) => {
        setStats(data);
        setStatsError('');
      })
      .catch((err: any) => {
        setStatsError(err?.message || 'Không tải được số liệu.');
      });
  }, []);

  useEffect(loadStats, [loadStats]);

  // Anything that changes a workshop changes both halves of the screen.
  const load = useCallback(() => {
    reloadList();
    loadStats();
  }, [reloadList, loadStats]);

  const set = (key: keyof typeof EMPTY_FORM) => (value: string) =>
    setForm((f) => ({ ...f, [key]: value }));

  function loadStaffOptions() {
    setStaffOptions(null);
    setStaffError('');
    API.admin.workshops
      .staffOptions()
      .then((data: any) => setStaffOptions(data.staff || []))
      .catch((err: any) => {
        setStaffError(err?.message || 'Không tải được danh sách nhân viên.');
        setStaffOptions([]);
      });
  }

  function openEditor(workshop?: WorkshopRow) {
    if (workshop && !workshop.upcoming) return;
    loadStaffOptions();
    setStaffIds((workshop?.staff || []).filter((s) => s.active).map((s) => s.id));
    setDroppedStaff((workshop?.staff || []).filter((s) => !s.active));
    if (workshop) {
      setEditingId(workshop.id);
      setForm({
        title: workshop.title,
        description: workshop.description ?? '',
        imageUrl: workshop.imageUrl ?? '',
        dateTime: toLocalInput(workshop.dateTime),
        endTime: workshop.endTime ? toLocalInput(workshop.endTime) : '',
        capacity: String(workshop.capacity),
        location: formatWorkshopLocation(workshop),
        ageRange: workshop.ageRange ?? '',
        price: String(workshop.price ?? 0),
        status: workshop.status ?? 'published',
      });
    } else {
      setEditingId(null);
      // Venue and price repeat between sessions, so carry the last ones over.
      const last = stats?.workshops.at(-1);
      setForm({
        ...EMPTY_FORM,
        location: last ? formatWorkshopLocation(last) : '',
        price: String(last?.price ?? 0),
      });
    }
    setFormError('');
    setEditorOpen(true);
  }

  /**
   * Uploads straight away and keeps the returned URL in the form, rather than
   * holding the file until save: the cover then shows in the live preview, and
   * a session that is never saved leaves only an orphan asset behind.
   */
  async function uploadCover(file: File) {
    setFormError('');
    setUploading(true);
    try {
      const form = new FormData();
      form.append('file', file);
      const { url } = await API.admin.workshops.uploadCover(form);
      set('imageUrl')(url);
      showToast('Đã tải ảnh bìa lên', 'success');
    } catch (err: any) {
      setFormError(err?.message || 'Không tải được ảnh lên.');
    } finally {
      setUploading(false);
    }
  }

  /** Header tally, so staff see the shape of the list without reading it. */
  const regCounts = registrations.reduce(
    (acc, r) => {
      if (r.status === 'cancelled') acc.cancelled++;
      else if (r.paidAt || r.amount === 0) acc.paid++;
      else acc.unpaid++;
      return acc;
    },
    { paid: 0, unpaid: 0, cancelled: 0 },
  );

  // The end time is what actually decides visibility, so a session already
  // under way does not count as past.
  const startsInPast =
    !!form.dateTime && new Date(form.endTime || form.dateTime).getTime() < Date.now();

  async function save() {
    setFormError('');
    if (form.title.trim().length < 3) return setFormError('Tên workshop phải có ít nhất 3 ký tự.');
    if (!form.dateTime) return setFormError('Chọn thời gian diễn ra.');
    if (form.location.trim().length < 3) return setFormError('Địa điểm phải có ít nhất 3 ký tự.');
    if (form.location.trim().length > 503) return setFormError('Địa điểm tối đa 503 ký tự.');
    const capacity = parseInt(form.capacity, 10);
    if (!capacity || capacity < 1) return setFormError('Sức chứa phải lớn hơn 0.');
    const price = parseInt(form.price, 10);
    if (isNaN(price) || price < 0) return setFormError('Học phí không được âm.');
    if (form.endTime && form.endTime <= form.dateTime) {
      return setFormError('Giờ kết thúc phải sau giờ bắt đầu.');
    }

    setSaving(true);
    const payload = {
      title: form.title.trim(),
      description: form.description.trim(),
      imageUrl: form.imageUrl.trim(),
      dateTime: fromLocalInput(form.dateTime),
      endTime: form.endTime ? fromLocalInput(form.endTime) : null,
      capacity,
      location: form.location.trim(),
      // The single location field now contains the complete place.
      address: null,
      ageRange: form.ageRange.trim(),
      price,
      status: form.status,
      staffIds,
    };

    try {
      if (editingId) {
        await API.admin.workshops.update(editingId, payload);
        showToast('Đã cập nhật workshop', 'success');
      } else {
        await API.admin.workshops.create(payload);
        setFilter('');
        setSearch('');
        setPage(1);
        showToast('Đã tạo workshop mới', 'success');
      }
      setEditorOpen(false);
      load();
    } catch (err: any) {
      setFormError(err?.message || 'Không lưu được workshop');
    } finally {
      setSaving(false);
    }
  }

  async function remove(workshop: WorkshopRow) {
    const extra = !workshop.upcoming && workshop.bookingCount > 0
      ? `\n\nBuổi này đã có ${workshop.bookingCount} lượt đăng ký — xoá buổi sẽ xoá luôn lịch sử đăng ký và đánh giá đi kèm.`
      : '';
    if (!await confirmAction(`Xoá workshop “${workshop.title}”?${extra}\n\nThao tác này không hoàn tác được.`)) return;
    try {
      await API.admin.workshops.remove(workshop.id);
      showToast('Đã xoá workshop', 'success');
      load();
    } catch (err: any) {
      showToast(err?.message || 'Không xoá được workshop', 'error');
    }
  }

  const openRegistrations = useCallback((workshop: WorkshopRow) => {
    setViewing(workshop);
    setRegState('loading');
    setRegistrations([]);
    API.admin.workshops
      .registrations(workshop.id)
      .then((data: any) => {
        setRegistrations(data.registrations || []);
        setRegState('ready');
      })
      .catch((err: any) => {
        setRegError(err?.message || 'Không tải được danh sách.');
        setRegState('error');
      });
  }, []);

  async function markRegistrationPaid(registrationId: string, amount: number) {
    if (!viewing) return;
    if (
      !await confirmAction(
        `Ghi nhận đã thu ${amount.toLocaleString('vi-VN')}đ cho lượt đăng ký này?\n\n` +
          'Chỉ dùng khi bạn đã cầm tiền hoặc kiểm tra tiền về tài khoản.',
      )
    )
      return;
    try {
      await API.admin.workshops.markRegistrationPaid(viewing.id, registrationId);
      showToast('Đã ghi nhận thanh toán', 'success');
      openRegistrations(viewing);
      load();
    } catch (err: any) {
      showToast(err?.message || 'Không ghi nhận được', 'error');
    }
  }

  // Only cancel and re-open: there is no "confirm" any more, because paying is
  // the confirmation and ticking an unpaid booking guaranteed nothing.
  async function setRegistrationStatus(registrationId: string, status: 'pending' | 'cancelled') {
    if (!viewing) return;
    try {
      await API.admin.workshops.setRegistrationStatus(viewing.id, registrationId, status);
      showToast(status === 'cancelled' ? 'Đã huỷ chỗ' : 'Đã mở lại chỗ', 'success');
      openRegistrations(viewing);
      // The seat count on the card changes when a booking is cancelled or
      // re-opened, so the list behind the dialog has to catch up too.
      load();
    } catch (err: any) {
      showToast(err?.message || 'Không cập nhật được', 'error');
    }
  }

  async function cancelRegistration(registrationId: string) {
    if (!viewing) return;
    if (!await confirmAction('Huỷ lượt đăng ký này? Chỗ sẽ được mở lại cho người khác.')) return;
    try {
      await API.admin.workshops.cancelRegistration(viewing.id, registrationId);
      showToast('Đã huỷ lượt đăng ký', 'success');
      openRegistrations(viewing);
      load();
    } catch (err: any) {
      showToast(err?.message || 'Không huỷ được', 'error');
    }
  }

  const upcomingCount = counts.upcoming || 0;
  const unstaffedCount = counts.unstaffed || 0;
  const pastCount = counts.past || 0;
  const allCount = counts.all || 0;

  // The studios already in use, offered to the editor so a session joins one
  // rather than spawning a near-duplicate spelling of it.
  const locationCounts = new Map<string, number>();
  for (const workshop of stats?.workshops || []) {
    const location = formatWorkshopLocation(workshop);
    if (location) locationCounts.set(location, (locationCounts.get(location) || 0) + 1);
  }
  const locationOptions = [...locationCounts].map(([value, count]) => ({ value, count }));

  const totals = stats?.totals;
  const loading = !stats && !statsError;

  // How full the programme is overall — the number staff actually act on.
  const fillRate =
    totals?.totalCapacity && totals.totalCapacity > 0
      ? Math.round(((totals.totalRegistrations || 0) / totals.totalCapacity) * 100)
      : 0;
  const viewingEnded = viewing ? !viewing.upcoming : false;

  const filters: Array<FilterOption<Filter>> = [
    { value: '', label: 'Tất cả', count: allCount },
    { value: 'upcoming', label: 'Sắp tới', count: upcomingCount },
    { value: 'past', label: 'Đã diễn ra', count: pastCount },
    { value: 'unstaffed', label: 'Chưa có người trực', count: unstaffedCount },
  ];

  return (
    <>
      <PageHeader
        title="Workshop"
        subtitle="Tạo buổi workshop, theo dõi sức chứa và danh sách đăng ký"
        actions={
          <button className="btn btn-primary" onClick={() => openEditor()}>
            + Tạo workshop
          </button>
        }
      />

      {/* The tiles come from a second request; if only that one fails the
          table is still usable, so say so rather than blanking the page. */}
      {statsError && (
        <div className="panel-note" style={{ marginBottom: 16 }}>
          <AdminIcon name="alert" size={16} /> Không tải được số liệu tổng: {statsError}{' '}
          <button className="btn btn-ghost btn-sm" onClick={loadStats}>
            Thử lại
          </button>
        </div>
      )}

      {/* Seats are children, cancelled bookings left out, over the sessions
          that are really on — the same counting the cards below use. */}
      <StatGrid>
        <StatCard
          icon={<AdminIcon name="workshop" />}
          tone="orange"
          loading={loading}
          value={totals?.liveCount ?? '—'}
          label="Buổi đang mở"
          hint={totals ? `${totals.upcomingCount || 0} sắp tới · ${totals.pastCount || 0} đã diễn ra${totals.cancelledCount ? ` · ${totals.cancelledCount} huỷ` : ''}` : undefined}
        />
        <StatCard
          icon={<AdminIcon name="seat" />}
          tone="blue"
          loading={loading}
          value={totals ? `${totals.totalRegistrations || 0}/${totals.totalCapacity || 0}` : '—'}
          label="Bé đã đăng ký / sức chứa"
          hint={totals ? `${fillRate}% lấp đầy · ${totals.totalFamilies || 0} gia đình` : undefined}
        />
        <StatCard
          icon={<AdminIcon name="check" />}
          tone="green"
          loading={loading}
          value={totals ? (totals.attendedSeats || 0).toLocaleString('vi-VN') : '—'}
          label="Bé đã tham gia"
          hint={totals?.pastBookedSeats ? `${totals.attendanceRate}% có mặt ở các buổi đã diễn ra` : 'Chưa có buổi nào kết thúc'}
        />
        <StatCard
          icon={<AdminIcon name="sales" />}
          tone="amber"
          loading={loading}
          value={
            totals ? (
              <>
                <span className="wsk-full">{money(totals.paidAmount || 0)}</span>
                {/* A phone's half-width tile cannot hold "3.750.000đ". */}
                <span className="wsk-short">{shortMoney(totals.paidAmount || 0)}</span>
              </>
            ) : '—'
          }
          label="Doanh thu workshop"
          hint={
            totals?.unpaidAmount
              ? `${money(totals.unpaidAmount)} chờ thu tại lớp`
              : totals?.rating
                ? `Phụ huynh chấm ${totals.rating.average.toLocaleString('vi-VN', { minimumFractionDigits: 1 })}/5 · ${totals.rating.count} đánh giá`
                : undefined
          }
        />
      </StatGrid>

      <Toolbar>
        <FilterPills options={filters} value={filter} onChange={(next) => setFilter(next)} />
        <SearchBox
          value={search}
          placeholder="Tìm theo tên buổi hoặc địa điểm…"
          onChange={setSearch}
        />
      </Toolbar>

      <Panel title="Danh sách workshop" flush>
        <BlockStates
          state={state}
          error={error}
          isEmpty={visible.length === 0}
          emptyIcon={<AdminIcon name="workshop" size={24} />}
          emptyTitle={filter || search ? 'Không có buổi nào' : 'Chưa có workshop'}
          emptyHint={
            filter || search
              ? 'Thử bỏ bộ lọc hoặc đổi từ khoá.'
              : 'Bấm “Tạo workshop” để mở buổi đầu tiên.'
          }
          onRetry={load}
        />
        {state === 'ready' && visible.length > 0 && (
          <ul className="wsc-list">
            {visible.map((w) => (
              <li key={w.id}>
                <WorkshopCard
                  w={w}
                  onDetail={() => openRegistrations(w)}
                  onEdit={() => openEditor(w)}
                  onRemove={() => remove(w)}
                />
              </li>
            ))}
          </ul>
        )}

        <Pagination page={page} pages={pages} total={total} unit="buổi" onChange={setPage} />
      </Panel>

      <Panel title="Theo địa điểm" flush>
        <table className="admin-table">
          <thead>
            <tr>
              <th>Địa điểm</th>
              <th style={{ textAlign: 'right' }}>Số buổi</th>
              <th style={{ textAlign: 'right' }}>Bé đăng ký / chỗ</th>
              <th style={{ textAlign: 'right' }}>Bé đã tham gia</th>
              <th style={{ textAlign: 'right' }}>Doanh thu</th>
            </tr>
          </thead>
          <tbody>
            <TableStates
              state={statsError ? 'error' : stats ? 'ready' : 'loading'}
              error={statsError}
              isEmpty={(stats?.byLocation.length ?? 0) === 0}
              columns={5}
              emptyIcon={<AdminIcon name="pin" size={24} />}
              emptyTitle="Chưa có dữ liệu"
              onRetry={loadStats}
            />
            {stats?.byLocation.map((row) => (
              <tr key={row.location}>
                <td className="ad-cell-main">{row.location}</td>
                <td className="ad-num">{row.workshopCount}</td>
                <td className="ad-num">
                  {row.totalRegistrations}
                  {row.totalCapacity ? <span className="ad-cell-sub"> / {row.totalCapacity}</span> : null}
                </td>
                <td className="ad-num">{row.attendedSeats ?? 0}</td>
                <td className="ad-num" style={{ color: 'var(--orange)' }}>{money(row.paidAmount || 0)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Panel>

      {editorOpen && (
        <Modal
          title={editingId ? 'Sửa workshop' : 'Tạo workshop'}
          subtitle={
            editingId
              ? 'Khách đã đăng ký sẽ thấy thông tin mới ngay'
              : 'Buổi mới hiện trên trang Workshop công khai ngay sau khi tạo'
          }
          width={880}
          onClose={() => setEditorOpen(false)}
          footer={
            <>
              <button className="btn btn-ghost" onClick={() => setEditorOpen(false)}>
                Hủy
              </button>
              <button className="btn btn-primary" disabled={saving} onClick={save}>
                {saving ? 'Đang lưu…' : editingId ? 'Lưu thay đổi' : 'Tạo workshop'}
              </button>
            </>
          }
        >
          {/* Exactly what the public card shows, previewed live — the form used
              to collect four fields while the site displayed nine, so an admin
              could not produce a session that matched the ones already up. */}
          <div className="ws-preview">
            <div className="ws-preview-photo">
              {form.imageUrl ? (
                <img src={form.imageUrl} alt="" onError={(e) => (e.currentTarget.style.opacity = '0.2')} />
              ) : (
                <AdminIcon name="workshop" size={22} />
              )}
            </div>
            <div className="ws-preview-main">
              <div className="ws-preview-label">Khách sẽ thấy</div>
              <div className="ws-preview-title">{form.title || 'Tên workshop'}</div>
              <div className="ws-preview-meta">
                <AdminIcon name="calendar" size={15} />{' '}
                {form.dateTime
                  ? formatWorkshopWhen({
                      dateTime: fromLocalInput(form.dateTime),
                      endTime: form.endTime ? fromLocalInput(form.endTime) : null,
                    })
                  : 'chưa chọn thời gian'}
                <br />
                <AdminIcon name="pin" size={15} /> {form.location || 'chưa nhập địa điểm'}
              </div>
              <div className="ws-preview-tags">
                {form.ageRange && <span className="tag">{form.ageRange}</span>}
                <span className="tag green">
                  {(parseInt(form.price, 10) || 0).toLocaleString('vi-VN')}đ
                </span>
                <span className="tag">{form.capacity || 0} chỗ</span>
              </div>
            </div>
          </div>

          <label className="field">
            <span className="field-label">
              Tên workshop <span className="req">*</span>
            </span>
            <input
              className="form-input"
              placeholder="VD: Vẽ Chậu & Gieo Hạt Đầu Tiên"
              value={form.title}
              onChange={(e) => set('title')(e.target.value)}
            />
          </label>

          <label className="field">
            <span className="field-label">Mô tả</span>
            <textarea
              className="form-input"
              rows={3}
              style={{ resize: 'vertical' }}
              placeholder="Bé sẽ làm gì trong buổi này?"
              value={form.description}
              onChange={(e) => set('description')(e.target.value)}
            />
            <span className="field-hint">Hiện trên thẻ workshop ở trang công khai</span>
          </label>

          {/* Saving a time that has already passed is accepted, but the
              session then never appears on the public page; WhenFields says
              so while the admin can still change it. Keyed by session so the
              "Giờ khác" choice starts from the session being edited. */}
          <WhenFields
            key={editingId ?? 'new'}
            start={form.dateTime}
            end={form.endTime}
            startsInPast={startsInPast}
            onChange={(next) => setForm((f) => ({ ...f, ...next }))}
          />

          <div className="field-grid">
            <div className="field">
              <span className="field-label">
                Sức chứa <span className="req">*</span>
              </span>
              <input
                className="form-input"
                type="number"
                min={1}
                max={1000}
                value={form.capacity}
                onChange={(e) => set('capacity')(e.target.value)}
              />
              {/* The room sizes Sprouty actually runs, so the usual case is
                  one click rather than a typed number. */}
              <PresetChips
                options={CAPACITY_PRESETS}
                value={form.capacity}
                onPick={set('capacity')}
                format={(n) => `${n} bé`}
              />
              <span className="field-hint">Số bé tối đa nhận đăng ký</span>
            </div>

            <div className="field">
              <span className="field-label">Học phí</span>
              <MoneyInput
                value={form.price}
                onChange={set('price')}
                placeholder="0"
                suggestions={WORKSHOP_PRICE_PRESETS}
              />
              <span className="field-hint">Chọn “Miễn phí” nếu buổi học không thu tiền</span>
            </div>
          </div>

          <div className="field">
            <span className="field-label">
              Địa điểm <span className="req">*</span>
            </span>
            {/* The studios already running sessions. Typed freely, the same
                room ends up spelled three ways and the location report splits
                it into three. */}
            <ComboField
              value={form.location}
              onChange={set('location')}
              options={locationOptions}
              placeholder="VD: Thành Phố Hồ Chí Minh"
              emptyHint="Chưa có địa điểm nào — gõ để thêm địa điểm đầu tiên."
            />
            <span className="field-hint">
              Nhập tên nơi tổ chức và địa chỉ trong cùng một ô. Thông tin này hiển thị cho khách và dùng để chỉ đường.
              {form.location.trim() && (
                <>
                  {' '}
                  <a href={mapsLink(form.location.trim())} target="_blank" rel="noopener noreferrer">
                    Xem thử trên Google Maps
                  </a>
                </>
              )}
            </span>
          </div>

          <div className="field">
            <span className="field-label">Nhân viên phụ trách</span>
            <WorkshopStaffPicker
              options={staffOptions}
              error={staffError}
              onRetry={loadStaffOptions}
              value={staffIds}
              onChange={setStaffIds}
              editingId={editingId}
              start={form.dateTime ? fromLocalInput(form.dateTime) : null}
              end={form.endTime ? fromLocalInput(form.endTime) : null}
            />
            {droppedStaff.length > 0 && (
              <span className="field-hint warn">
                {droppedStaff.map((s) => s.name).join(', ')} không còn là nhân viên đang hoạt động — sẽ được gỡ khỏi buổi khi lưu.
              </span>
            )}
            <span className={`field-hint${!staffIds.length && form.status === 'published' && !startsInPast ? ' warn' : ''}`}>
              {!staffIds.length && form.status === 'published' && !startsInPast
                ? 'Chưa giao cho ai — vẫn lưu được, nhưng chưa nhân viên nào thấy buổi này cho tới khi bạn giao.'
                : 'Chỉ người được giao mới thấy buổi này, tra vé và điểm danh được.'}
            </span>
          </div>

          <div className="field">
            <span className="field-label">Độ tuổi phù hợp</span>
            <input
              className="form-input"
              placeholder="VD: 4–8 tuổi"
              value={form.ageRange}
              onChange={(e) => set('ageRange')(e.target.value)}
            />
            {/* One spelling of each band. The shop groups by this exact
                string, so a hyphen where the others use an en dash shows up
                in the filter list as a second, near-identical option. */}
            <PresetChips
              options={AGE_PRESETS}
              value={form.ageRange}
              onPick={set('ageRange')}
            />
          </div>

          {/* A real upload. This was a text box for a URL, which meant an admin
              had to get the file onto the server some other way first and then
              type its path — there was no other way. */}
          <div className="field">
            <span className="field-label">Ảnh bìa</span>
            <div className="ws-cover-pick">
              <div className="ws-cover-preview">
                {form.imageUrl ? (
                  <img src={form.imageUrl} alt="" />
                ) : (
                  <AdminIcon name="images" size={22} />
                )}
              </div>
              <div className="ws-cover-actions">
                <label className={`btn btn-ghost btn-sm${uploading ? ' disabled' : ''}`}>
                  {uploading ? 'Đang tải lên…' : form.imageUrl ? 'Đổi ảnh' : 'Chọn ảnh từ máy'}
                  <input
                    type="file"
                    accept="image/*"
                    hidden
                    disabled={uploading}
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      if (file) uploadCover(file);
                      e.target.value = '';
                    }}
                  />
                </label>
                {form.imageUrl && (
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => set('imageUrl')('')}
                  >
                    Gỡ ảnh
                  </button>
                )}
                <span className="field-hint">
                  JPG, PNG hoặc WEBP · tối đa 10MB. Ảnh ngang đẹp nhất (tỷ lệ 4:3).
                </span>
              </div>
            </div>
          </div>

          <div className="field">
            <span className="field-label">Trạng thái</span>
            <div className="status-choices">
              {WS_STATUS_CHOICES.map((choice) => (
                <label
                  key={choice.value}
                  className={`status-choice${form.status === choice.value ? ' active' : ''}`}
                >
                  <input
                    type="radio"
                    name="ws-status"
                    checked={form.status === choice.value}
                    onChange={() => set('status')(choice.value)}
                  />
                  <div>
                    <strong>{choice.label}</strong>
                    <div className="status-choice-hint">{choice.hint}</div>
                  </div>
                </label>
              ))}
            </div>
          </div>

          {formError && <div className="form-error">{formError}</div>}
        </Modal>
      )}

      {viewing && (
        <Modal
          title={viewing.title}
          subtitle={`${formatWorkshopWhen(viewing)} · ${caseOf(viewing).label}`}
          width={940}
          onClose={() => setViewing(null)}
          footer={
            <>
              {!viewingEnded && (
                <button className="btn btn-ghost" onClick={() => { const w = viewing; setViewing(null); openEditor(w); }}>
                  Sửa buổi này
                </button>
              )}
              <button className="btn btn-ghost" onClick={() => setViewing(null)}>
                Đóng
              </button>
            </>
          }
        >
          {/* The session itself first, so the list below has its context. */}
          <div className="wsd-head">
            <div className="wsd-cover">
              {viewing.imageUrl ? <img src={viewing.imageUrl} alt="" /> : <AdminIcon name="workshop" size={24} />}
            </div>
            <div className="wsd-info">
              <div className="wsc-pills">
                <Pill tone={caseOf(viewing).tone}>{caseOf(viewing).label}</Pill>
                {viewing.needsStaff && <Pill tone="amber">Chưa có người trực</Pill>}
              </div>
              <p><AdminIcon name="calendar" size={14} /> {formatWorkshopWhen(viewing)}{lengthOf(viewing) ? ` (${lengthOf(viewing)})` : ''} · {fromNow(viewing.dateTime)}</p>
              <p><AdminIcon name="pin" size={14} /> {formatWorkshopLocation(viewing)}</p>
              <p><AdminIcon name="user" size={14} /> {viewing.ageRange || 'Mọi độ tuổi'} · {viewing.price > 0 ? `${money(viewing.price)}/bé` : 'Miễn phí'} · {viewing.capacity} chỗ</p>
              <p>
                <AdminIcon name="users" size={14} /> Người trực:{' '}
                {viewing.staff?.length ? viewing.staff.map((s) => s.name).join(', ') : 'chưa giao cho ai'}
              </p>
              {viewing.description && <p className="wsd-desc">{viewing.description}</p>}
            </div>
          </div>

          <div className="wsd-tiles">
            <div>
              <span>Đăng ký</span>
              <b>{viewing.registrations}/{viewing.capacity} bé</b>
              <em>{viewing.families || 0} gia đình{viewing.cancelledFamilies ? ` · ${viewing.cancelledFamilies} huỷ` : ''}</em>
            </div>
            <div>
              <span>Thanh toán</span>
              <b>{viewing.paidSeats || 0} bé đã trả</b>
              <em>
                {viewing.onlineSeats || 0} chuyển khoản · {viewing.onsiteSeats || 0} trả tại lớp
                {viewing.freeSeats ? ` · ${viewing.freeSeats} miễn phí` : ''}
              </em>
            </div>
            <div>
              <span>{viewingEnded || viewing.started ? 'Có mặt' : 'Còn trống'}</span>
              <b>
                {viewingEnded || viewing.started
                  ? `${viewing.attendedSeats || 0}/${viewing.registrations} bé`
                  : `${Math.max(0, viewing.capacity - viewing.registrations)} chỗ`}
              </b>
              <em>
                {viewingEnded
                  ? `${Math.max(0, viewing.registrations - (viewing.attendedSeats || 0))} bé vắng`
                  : `${viewing.checkedInFamilies || 0} gia đình đã điểm danh`}
              </em>
            </div>
            <div>
              <span>Doanh thu</span>
              <b>{money(viewing.paidAmount || 0)}</b>
              <em>{viewing.unpaidAmount ? `chờ thu ${money(viewing.unpaidAmount)}` : 'Không còn khoản chờ thu'}</em>
            </div>
            {viewing.rating && (
              <div>
                <span>Đánh giá</span>
                <b>{viewing.rating.average.toLocaleString('vi-VN', { minimumFractionDigits: 1 })}/5</b>
                <em>
                  <Link to={`/admin/reviews?type=workshop&workshopId=${viewing.id}`}>{viewing.rating.count} phụ huynh đánh giá</Link>
                </em>
              </div>
            )}
          </div>

          <h3 className="wsd-section">Danh sách đăng ký</h3>
          <BlockStates
            state={regState}
            error={regError}
            isEmpty={registrations.length === 0}
            emptyIcon={<AdminIcon name="seat" size={24} />}
            emptyTitle="Chưa có ai đăng ký"
            emptyHint="Khách đăng ký từ trang Workshop sẽ hiện ở đây."
          />
          {/* Two dense lines per person. The first pass gave each registration a
              2×2 labelled grid and a row of wide buttons — one booking filled
              the dialog, and a full session would have run for pages. */}
          {regState === 'ready' && registrations.length > 0 && (
            <div className="ws-reg-summary">
              {regCounts.paid > 0 && (
                <span className="ok"><AdminIcon name="check" size={14} /> {regCounts.paid} đã thanh toán</span>
              )}
              {regCounts.unpaid > 0 && (
                <span className="wait"><AdminIcon name="clock" size={14} /> {regCounts.unpaid} chưa thanh toán</span>
              )}
              {regCounts.cancelled > 0 && (
                <span className="off"><AdminIcon name="close" size={14} /> {regCounts.cancelled} đã huỷ</span>
              )}
            </div>
          )}
          {regState === 'ready' &&
            registrations.map((r, i) => (
              <div className={`ws-reg${r.status === 'cancelled' ? ' cancelled' : ''}`} key={r.id}>
                <div className="ws-reg-line">
                  <span className="ws-reg-no">{i + 1}</span>
                  <span className="ws-reg-name">
                    {r.guestName || r.user?.name || 'Khách vãng lai'}
                  </span>
                  <Pill tone={bookingState(r).tone}>{bookingState(r).label}</Pill>
                  {attendanceOf(r, viewingEnded) && (
                    <Pill tone={attendanceOf(r, viewingEnded)!.tone}>{attendanceOf(r, viewingEnded)!.label}</Pill>
                  )}
                  {r.paymentMethod === 'onsite' && !r.paidAt && r.status !== 'cancelled' && (
                    <span className="ws-reg-onsite">trả tại buổi học</span>
                  )}
                  <span className="ws-reg-spacer" />
                  {!viewingEnded && (
                  <span className="ws-reg-btns">
                    {/* Paid at the door, or transferred without the reference —
                        either way the webhook never saw it. */}
                    {!r.paidAt && r.amount > 0 && r.status !== 'cancelled' && (
                      <button
                        className="act-btn act-paid"
                        title="Ghi nhận đã thu tiền"
                        onClick={() => markRegistrationPaid(r.id, r.amount)}
                      >
                        <AdminIcon name="sales" size={16} />
                      </button>
                    )}
                    {r.status !== 'cancelled' ? (
                      <button
                        className="act-btn act-del"
                        title="Huỷ chỗ (giữ lại bản ghi)"
                        onClick={() => setRegistrationStatus(r.id, 'cancelled')}
                      >
                        <AdminIcon name="close" size={16} />
                      </button>
                    ) : (
                      <button
                        className="act-btn act-edit"
                        title="Mở lại chỗ"
                        onClick={() => setRegistrationStatus(r.id, 'pending')}
                      >
                        <AdminIcon name="refresh" size={16} />
                      </button>
                    )}
                    <button
                      className="act-btn act-del"
                      title="Xoá hẳn khỏi danh sách"
                      onClick={() => cancelRegistration(r.id)}
                    >
                      <AdminIcon name="trash" size={16} />
                    </button>
                  </span>
                  )}
                </div>

                <div className="ws-reg-meta">
                  {/* Tappable: staff call these from a phone at the door. */}
                  {r.guestPhone ? (
                    <a href={`tel:${r.guestPhone}`}><AdminIcon name="phone" size={14} /> {r.guestPhone}</a>
                  ) : (
                    <span><AdminIcon name="phone" size={14} /> —</span>
                  )}
                  {(r.guestEmail || r.user?.email) && (
                    <span className="ws-reg-email"><AdminIcon name="mail" size={14} /> {r.guestEmail || r.user?.email}</span>
                  )}
                  <span><AdminIcon name="user" size={14} /> {r.childAge || 'chưa rõ tuổi'}</span>
                  <span>{r.childCount} bé</span>
                  {r.amount > 0 && (
                    <span>
                      <AdminIcon name="sales" size={14} /> {r.amount.toLocaleString('vi-VN')}đ
                      {' · '}
                      {r.paymentMethod === 'online' ? 'chuyển khoản' : 'tại lớp'}
                    </span>
                  )}
                  {r.amount === 0 && r.status !== 'cancelled' && <span>Suất miễn phí</span>}
                  <span className="ws-reg-when">
                    {new Date(r.createdAt).toLocaleString('vi-VN', {
                      day: '2-digit',
                      month: '2-digit',
                      hour: '2-digit',
                      minute: '2-digit',
                    })}
                  </span>
                </div>

                {r.note && (
                  <div className="ws-reg-note">
                    <AdminIcon name="blog" size={14} /> {r.note}
                  </div>
                )}
              </div>
            ))}
        </Modal>
      )}
    </>
  );
}
