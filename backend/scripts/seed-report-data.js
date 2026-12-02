/**
 * Data for the sales report: one month of the shop, 20/10 → 20/11/2026.
 *
 *   - the orders already in the shop are removed, with the product reviews
 *     written on them, so the report holds this month and nothing else;
 *   - four more products on sale (two kits, two books), so the shop sells ten;
 *   - 26 sample customers and 34 paid, delivered orders across those ten
 *     products — standard and Smart, one to three units, single and mixed
 *     baskets, repeat buyers, every carrier and every way an order arrives —
 *     plus two orders cancelled before payment;
 *   - 20 of those customers buy VIP Garden (13 monthly, 7 yearly plans);
 *   - a review on every one of the 34 orders (one per product in the basket),
 *     from five stars to two, most answered by Sprouty;
 *   - a workshop on Saturday 14/11/2026, 15:00–17:00: 21 children booked by
 *     14 families, 20 came, one family cancelled, one seat paid for by the
 *     "mua 3 tặng 1" reward, and eight parents' reviews.
 *
 *   node scripts/seed-report-data.js            create (or re-create) it all
 *   node scripts/seed-report-data.js --undo     put the shop back as it was
 *
 * Every row it creates has an id starting with "crpt", so --undo removes
 * exactly those and nothing else; running it again first undoes the last
 * run, so the result is the same however often it runs. The four products
 * are found by name: --undo deletes them when no other order uses them, and
 * otherwise only takes them off sale.
 *
 * The orders and reviews it removes are copied first into one activity-log
 * row ("order.report_seed.backup"), and --undo writes them back from there:
 * same ids, same dates, VIP time and star ratings recomputed.
 *
 * Sample customers sign in with a Gmail-style address and the demo password
 * (DEMO_PASSWORD, default 123456). The demo customers already in the database
 * (customer accounts on @sprouty.local) move to a Gmail-style address too;
 * --undo gives them their old one back. Nothing here sends email.
 *
 * Refuses to run in production, because it replaces the orders the sales
 * report counts — unless REPORT_SEED_FORCE=1 says that is wanted:
 *
 *   REPORT_SEED_FORCE=1 node scripts/seed-report-data.js
 */

import { createHash } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import bcrypt from 'bcryptjs';
import { recomputeProductRating } from '../src/services/reviews.js';
import { syncWorkshopRewards } from '../src/services/rewards.js';
import { recomputeVipUntil } from '../src/services/membership.js';

const UNDO = process.argv.includes('--undo');

if (process.env.NODE_ENV === 'production' && process.env.REPORT_SEED_FORCE !== '1') {
  console.error('Script này xoá đơn hiện có và tạo đơn hàng mẫu cho báo cáo — không chạy trên production (REPORT_SEED_FORCE=1 để chạy có chủ đích).');
  process.exit(1);
}

const prisma = new PrismaClient();
const PASSWORD = process.env.DEMO_PASSWORD || '123456';
const PREFIX = 'crpt';
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const NOW = new Date();

/** A stable id for a row this script owns: same label, same id, every run. */
function rid(label) {
  const hex = createHash('sha256').update(`sprouty-report:${label}`).digest('hex');
  return PREFIX + BigInt(`0x${hex}`).toString(36).slice(0, 21);
}
const mine = { startsWith: PREFIX };
/** The activity-log row holding what the run removed, for --undo. */
const BACKUP_ID = rid('backup');
const BACKUP_ACTION = 'order.report_seed.backup';

/** Vietnam wall-clock time: vn('10-20 09:12') is 20/10/2026 09:12 +07. */
const vn = (s) => new Date(`2026-${s.slice(0, 5)}T${s.slice(6)}:00+07:00`);
const plus = (d, ms) => new Date(d.getTime() + ms);
/** Nothing this script writes may sit in the future. */
const past = (d, slackHours = 2) => (d.getTime() < NOW.getTime() - slackHours * HOUR ? d : new Date(NOW.getTime() - slackHours * HOUR));
/** A small, stable "random" number for a label, 0 ≤ n < max. */
const jitter = (label, max) => Number.parseInt(createHash('md5').update(label).digest('hex').slice(0, 8), 16) % max;

// ── The catalogue ────────────────────────────────────────────────────────

/** The six kits the shop already sells, by the names the seed guarantees. */
const KITS = {
  bean: 'Đậu Leo Xanh',
  carrot: 'Cà Rốt Cam',
  corn: 'Bắp Ngô Vàng',
  pepper: 'Ớt Lửa',
  sunflower: 'Hướng Dương',
  tomato: 'Cà Chua Đỏ',
};

const KIT_PHOTOS = ['/assets/images/sprouty-icons/StandardVariant.png', '/assets/images/sprouty-icons/SmartVariant.png'];

/** Adjusted catalog prices for the 6 base kits (89k–119k accessible tier). */
const BASE_KIT_PRICES = {
  bean: { price: 99000, oldPrice: 135000 },
  carrot: { price: 99000, oldPrice: 130000 },
  corn: { price: 105000, oldPrice: null },
  pepper: { price: 105000, oldPrice: null },
  sunflower: { price: 115000, oldPrice: 145000 },
  tomato: { price: 119000, oldPrice: null },
};

/** The two extra kits this script puts on sale, taking the shop from six to eight. */
const NEW_PRODUCTS = {
  herb: {
    name: 'Rau Thơm Mix',
    description: 'Gieo hỗn hợp hạt húng quế, tía tô và rau mùi, theo dõi từng lá non trên web và hái rau thơm thật sau vài tuần — bộ dễ trồng nhất cho bé lần đầu làm vườn.',
    price: 95000, oldPrice: 120000, kit: true, speciesKey: 'herb', plantLabel: 'Rau thơm',
    ageRange: '4–10 tuổi', collection: 'Bộ khởi đầu', emoji: '🌿', badge: 'new', bgColor: '#F0FDF4',
    images: KIT_PHOTOS,
  },
  mystery: {
    name: 'Hạt Mầm Bí Ẩn',
    description: 'Một gói hạt giấu tên lấy từ các loại cây của Sprouty: bé gieo, chăm và tự đoán xem đó là cây gì khi lá thật xuất hiện. Kèm thẻ gợi ý để cả nhà cùng đoán.',
    price: 89000, oldPrice: null, kit: true, speciesKey: null, plantLabel: 'Cây bí ẩn',
    ageRange: '4–10 tuổi', collection: 'Bộ khởi đầu', emoji: '🌱', badge: null, bgColor: '#FEF5EA',
    images: [KIT_PHOTOS[1], KIT_PHOTOS[0]],
  },
};
const NEW_PRODUCT_NAMES = Object.values(NEW_PRODUCTS).map((p) => p.name);
const RETIRED_BOOK_NAMES = ['Sách Tranh: Hành Trình Của Hạt Mầm', 'Sổ Tay Nhà Vườn Nhí'];

// ── The customers ────────────────────────────────────────────────────────

const HCM = 'TP Hồ Chí Minh';
const CUSTOMERS = {
  c01: ['nhungnguyen', 'Nguyễn Thị Hồng Nhung', '15 Nguyễn Thị Thập, Phường Tân Mỹ', HCM, 1],
  c03: ['yenle', 'Lê Hoàng Yến', '18 Võ Văn Ngân, Phường Thủ Đức', HCM, 2],
  c05: ['tamdo', 'Đỗ Thanh Tâm', '120 Nam Kỳ Khởi Nghĩa, Phường Xuân Hoà', HCM, 1],
  c07: ['thubui', 'Bùi Anh Thư', '9 Phan Đăng Lưu, Phường Phú Nhuận', HCM, 1],
  c09: ['linhdang', 'Đặng Mỹ Linh', '33 Quang Trung, Phường Gò Vấp', HCM, 2],
  c12: ['oanhphan', 'Phan Thị Kim Oanh', '45 Cộng Hoà, Phường Tân Sơn Hoà', HCM, 1],
  c16: ['dangvu', 'Vũ Hải Đăng', '102 Huỳnh Tấn Phát, Phường Tân Thuận', HCM, 1],
  c21: ['namnguyenhoang', 'Nguyễn Hoàng Nam', '8 Trần Não, Phường An Khánh', HCM, 1],
};
/** Registered web accounts who browsed without placing an order yet (brings external customers to 21). */
const REGISTERED_ONLY = {
  r01: ['minhthuhoang', 'Hoàng Minh Thư', '10-23 19:12'],
  r02: ['quanghuytran', 'Trần Quang Huy', '10-28 08:45'],
  r03: ['ngocanhpham', 'Phạm Ngọc Ánh', '11-02 21:05'],
  r04: ['thanhhaivo', 'Võ Thanh Hải', '11-08 14:30'],
  r05: ['khanhlinhngo', 'Ngô Khánh Linh', '11-14 16:20'],
  r06: ['giabaohuynh', 'Huỳnh Gia Bảo', '11-22 11:05'],
};
const phoneOf = (key) => `09123456${String(9 + Number(key.slice(1))).padStart(2, '0')}`;

/** "Nguyễn Thị Hồng Nhung" → "hongnhungnguyen": given name, family name, no accents or dots. */
function nameSlug(name) {
  const words = name
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[đĐ]/g, 'd')
    .toLowerCase()
    .replace(/[^a-z\s]/g, '')
    .split(/\s+/)
    .filter(Boolean);
  if (words.length < 2) return words[0] || 'khachhang';
  const given = words.length === 2 ? words[1] : words.slice(-2).join('');
  return `${given}${words[0]}`;
}

/**
 * A Gmail-style address for a sample account — the slug and two digits, as
 * people pick them — that no other account here holds. Stable from run to
 * run for the same slug.
 */
async function freeGmail(slug, taken) {
  for (let n = 0; n < 20; n++) {
    const email = `${slug}${80 + ((jitter(`gmail:${slug}`, 20) + n) % 20)}@gmail.com`;
    if (taken.has(email)) continue;
    if (await prisma.user.findUnique({ where: { email }, select: { id: true } })) continue;
    taken.add(email);
    return email;
  }
  throw new Error(`Không tìm được email trống cho ${slug}.`);
}

// ── The orders ───────────────────────────────────────────────────────────
//
// [when (VN), customer, [[product, qty, 'smart'?]], options]
// options: note, ship (days in transit, default by city), by (who confirmed
// delivery: customer/staff/auto), manual (paid by hand, no webhook), carrier.

const ORDERS = [
  ['10-21 09:15', 'c05', [['bean', 1], ['carrot', 1]]],
  ['10-24 14:20', 'c01', [['tomato', 1]]],
  ['10-27 19:40', 'c05', [['sunflower', 1]], { note: 'Mua thêm bộ hướng dương cho bé trồng cùng chậu ở ban công.' }],
  ['10-31 10:05', 'c03', [['corn', 1]], { by: 'staff' }],
  ['11-03 16:30', 'c07', [['pepper', 1]]],
  ['11-06 11:10', 'c09', [['herb', 1]], { by: 'auto' }],
  ['11-09 20:15', 'c12', [['mystery', 1]], { manual: true }],
  ['11-12 09:50', 'c01', [['bean', 1]], { by: 'staff' }],
  ['11-15 15:20', 'c16', [['carrot', 1], ['herb', 1]]],
  ['11-18 14:10', 'c21', [['mystery', 1]]],
];

/** Placed and never paid. */
const CANCELLED = [
  ['11-10 22:10', 'c12', [['sunflower', 1]]],
];

/**
 * VIP Garden: monthly plan ONLY (20.000đ/tháng).
 * All 8 kit buyers subscribe to Month 1, and 2 of them renew for Month 2 (10 orders = 200.000đ).
 */
const VIP = [
  ['10-21 21:30', 'c05', 'month'],
  ['10-24 20:10', 'c01', 'month'],
  ['10-31 19:35', 'c03', 'month'],
  ['11-03 20:20', 'c07', 'month'],
  ['11-06 18:40', 'c09', 'month'],
  ['11-10 08:15', 'c12', 'month'],
  ['11-15 20:05', 'c16', 'month'],
  ['11-18 19:45', 'c21', 'month'],
  // Month 2 renewals (~30 days after Month 1)
  ['11-20 10:15', 'c05', 'month'],
  ['11-23 19:30', 'c01', 'month'],
];
// What the VIP checkout writes on its orders (routes/membership.js).
const VIP_NOTE = 'vip.checkout';
const VIP_NO_DELIVERY = 'Gói thành viên VIP Garden — tự động nâng cấp tài khoản, không giao hàng.';

// One review per order and product: [stars, tags, text, days after delivery, options]
const REVIEWS = {
  '0:bean': [5, ['Cây 3D sinh động', 'Hướng dẫn dễ hiểu', 'Đáng tiền'], 'Đậu leo nảy mầm rất nhanh, hai tuần đã vươn lá xanh mướt. Bé rất thích đối chiếu từng chặng cây trên web và trên app.', 10, { reply: true }],
  '0:carrot': [4, ['Hướng dẫn dễ hiểu', 'Cây 3D sinh động'], 'Cà rốt lên mầm hơi chậm (khoảng 9 ngày) nhưng thẻ hướng dẫn đã dặn trước nên bé không nản. Phần theo dõi củ phình trên web làm rất hay.', 11, { reply: true }],
  '1:tomato': [5, ['Bé rất thích', 'Hạt nảy mầm tốt', 'Cây 3D sinh động'], 'Bé nhà mình 6 tuổi, ngày nào đi học về cũng chạy ra xem chậu cà chua. Hạt lên mầm sau 5 ngày, cây 3D trên web cũng lớn theo nên bé rất hào hứng.', 7, { reply: true }],
  '2:sunflower': [5, ['Bé rất thích', 'Đóng gói cẩn thận'], 'Mua thêm bộ hướng dương cho bé. Hộp đóng gói đẹp, có thẻ Plant Buddy và cọ vẽ chậu dễ thương, giá chưa tới 120k rất hợp lý.', 8, { reply: true }],
  '3:corn': [5, ['Bé rất thích', 'Hướng dẫn dễ hiểu'], 'Bắp lên nhanh, cây thẳng và khoẻ. Bé chăm cây đều mỗi sáng rồi vào app mở khoá mốc mới rất hào hứng.', 8],
  '4:pepper': [4, ['Cây 3D sinh động', 'Hướng dẫn dễ hiểu'], 'Gieo 4 hạt lên 3 cây, cây ớt khoẻ. Bé thích nhất phần tự thụ phấn trên web. Trừ 1 sao vì trời lạnh hạt lên hơi chậm.', 9],
  '5:herb': [5, ['Hạt nảy mầm tốt', 'Giao hàng nhanh'], 'Rau thơm mọc xanh tốt ở ban công, dễ trồng nhất cho bé mới bắt đầu. Sáng nào bé cũng ra kiểm tra lá non.', 7, { reply: true }],
  '6:mystery': [5, ['Bé rất thích', 'Hạt nảy mầm tốt'], 'Ý tưởng hạt bí ẩn quá hay! Bé đoán mãi tới khi ra lá thật mới biết là cây gì. Cả nhà cùng đoán rất vui.', 6, { reply: true }],
  '7:bean': [5, ['Giao hàng nhanh', 'Bé rất thích'], 'Mua lần hai cho bé anh trồng cùng em. Đậu nảy mầm chỉ sau 3 ngày, hai anh em so cây 3D trên web suốt.', 5, { reply: true }],
  '8:carrot': [5, ['Bé rất thích', 'Đóng gói cẩn thận'], 'Mua làm quà sinh nhật cho bé 5 tuổi, hộp chậu vẽ kèm màu nước rất dễ thương. Cả nhà cùng tô chậu và gieo hạt vui cả cuối tuần.', 4, { reply: true }],
  '8:herb': [5, ['Đáng tiền', 'Hạt nảy mầm tốt'], 'Kèm thêm bộ rau thơm để hai chị em mỗi bé một chậu, hạt lên đều và thơm lắm.', 4],
  '9:mystery': [5, ['Bé rất thích', 'Đáng tiền'], 'Giá dưới 90k mà đủ chậu, đất nén, cọ màu và mã kích hoạt cây 3D. Bé rất háo hức chờ đoán xem là cây gì.', 3, { reply: true }],
};

/** Sprouty's answers, by how the review went. */
const REPLIES = {
  good: [
    'Cảm ơn anh/chị đã dành thời gian đánh giá! Sprouty rất vui khi bé thích bạn cây của mình. Chúc bé và cây cùng lớn thật khoẻ nhé!',
    'Cảm ơn gia đình mình đã tin chọn Sprouty! Hẹn gặp bé ở những mùa cây tiếp theo nhé.',
    'Sprouty cảm ơn anh/chị nhiều! Bé chăm cây giỏi quá, nhớ chụp ảnh cây lưu vào Album Cây Kỷ Niệm nha.',
  ],
  mid: 'Cảm ơn anh/chị đã góp ý! Sprouty ghi nhận và sẽ cải thiện để lần sau bé có trải nghiệm tốt hơn. Nếu cần hỗ trợ thêm, anh/chị cứ nhắn cho Sprouty nhé.',
  bad: 'Sprouty thành thật xin lỗi vì trải nghiệm chưa tốt. Bộ phận chăm sóc khách hàng đã liên hệ và gửi bù viên đất nén cho anh/chị. Mong bé vẫn có một mùa cây vui!',
  late: 'Sprouty xin lỗi vì đơn đến trễ hơn hẹn. Sprouty đã làm việc lại với đơn vị vận chuyển để những đơn sau đúng hẹn hơn. Cảm ơn anh/chị đã thông cảm!',
};

// ── The workshop ─────────────────────────────────────────────────────────

const WORKSHOP = {
  title: 'Vườn Rau Mầm Cuối Tuần — Buổi trải nghiệm',
  description: 'Buổi trải nghiệm dùng thử (thu phí nguyên liệu ưu đãi 50.000đ/bé): bé gieo hạt rau mầm vào khay, tự vẽ trang trí chậu và làm thí nghiệm nhỏ về ánh sáng và nước. Mỗi bé mang về một khay rau mầm và thẻ nhật ký chăm cây ở nhà.',
  imageUrl: '/assets/images/workshop/2.jpg',
  dateTime: vn('11-14 15:00'),
  endTime: vn('11-14 17:00'),
  capacity: 24,
  ageRange: '4–9 tuổi',
  price: 50000,
};

// [family, children, ages, 'online'|'onsite'|'reward', booked at, checked in at | null, came, options]
// family is a customer key, or [name, phone] for a guest without an account.
const BOOKINGS = [
  ['c01', 2, '5 và 7 tuổi', 'online', '11-02 21:10', '14:48', 2],
  ['c03', 1, '6 tuổi', 'online', '11-04 09:30', '14:52', 1],
  ['c05', 1, '6 tuổi', 'reward', '11-05 20:00', '14:55', 1, { note: 'Dùng suất tặng của chương trình mua 3 tặng 1.' }],
  ['c07', 2, '4 và 6 tuổi', 'online', '11-06 12:15', '14:50', 2],
  ['c09', 1, '7 tuổi', 'online', '11-07 19:40', '14:57', 1],
  ['c12', 3, '5, 7 và 9 tuổi', 'online', '11-08 08:20', '15:02', 2, { note: 'Bé lớn hơi ngại đất bẩn, nhờ cô để ý giúp.' }],
  ['c16', 1, '8 tuổi', 'onsite', '11-09 18:05', '14:58', 1],
  ['c21', 2, '6 và 8 tuổi', 'online', '11-10 22:05', '14:53', 2],
  [['Phạm Thị Thu Trang', '0912345660'], 1, '5 tuổi', 'online', '11-09 10:00', '14:49', 1],
  [['Nguyễn Đức Thịnh', '0912345661'], 2, '6 tuổi (sinh đôi)', 'onsite', '11-10 08:40', '14:46', 2],
  [['Lê Ngọc Bích', '0912345662'], 1, '7 tuổi', 'online', '11-11 15:20', '14:59', 1],
  [['Trần Quang Vinh', '0912345663'], 2, '4 và 9 tuổi', 'online', '11-12 20:45', '15:04', 2],
  [['Hoàng Thị Mai', '0912345664'], 1, '6 tuổi', 'onsite', '11-12 21:30', '15:06', 1, { note: 'Có thể đến trễ khoảng 5 phút.' }],
  [['Võ Thành Trung', '0912345665'], 1, '8 tuổi', 'online', '11-13 09:10', '14:51', 1],
  [['Đặng Thu Hương', '0912345666'], 1, '5 tuổi', 'onsite', '11-10 19:15', null, 0, { cancelled: true, note: 'Bé bị sốt, xin huỷ chỗ.' }],
];

const WORKSHOP_REVIEWS = {
  c01: [5, ['Bé rất vui', 'Hướng dẫn viên nhiệt tình', 'Tổ chức chu đáo'], 'Hai bé nhà mình được cô hướng dẫn gieo hạt rau mầm và vẽ chậu, về nhà vẫn kể mãi. Buổi chiều hai tiếng trôi qua rất nhanh.'],
  c03: [5, ['Bé học được nhiều điều', 'Hoạt động hấp dẫn'], 'Bé hiểu vì sao cây cần ánh sáng qua thí nghiệm nhỏ. Mang về một khay rau mầm, vài ngày sau đã ăn được.'],
  c05: [5, ['Bé rất vui', 'Không gian thoải mái'], 'Dùng suất tặng từ chương trình mua 3 tặng 1. Không gian thoáng, có chỗ cho phụ huynh ngồi chờ. Rất đáng!'],
  c07: [4, ['Hoạt động hấp dẫn', 'Hướng dẫn viên nhiệt tình'], 'Hai bé rất thích phần vẽ chậu. Cuối buổi hơi gấp vì đông bé, nhưng nhìn chung rất ổn.'],
  c09: [5, ['Đúng giờ', 'Tổ chức chu đáo'], 'Bắt đầu đúng 3 giờ, kết thúc đúng 5 giờ. Điểm danh bằng mã vé nên vào lớp rất nhanh.'],
  c12: [4, ['Bé rất vui', 'Bé học được nhiều điều'], 'Đăng ký 3 bé nhưng hôm đó một bé bị ốm nên chỉ đi được 2. Về nhà các bé tự chăm khay rau mầm rất chăm chỉ.'],
  c16: [5, ['Hướng dẫn viên nhiệt tình', 'Bé rất vui'], 'Thầy cô hướng dẫn rất kiên nhẫn với bé nhút nhát nhà mình. Cuối buổi bé đã chủ động giơ tay hỏi.'],
  c21: [3, ['Lớp quá đông', 'Bé rất vui'], 'Bé vui nhưng lớp hơn 20 bé nên hơi ồn, các bé nhỏ khó nghe hướng dẫn. Mong buổi sau chia nhóm nhỏ hơn.'],
};

const CARRIERS = [
  ['Giao Hàng Nhanh', 'GHN'],
  ['Giao Hàng Tiết Kiệm', 'S'],
  ['Viettel Post', 'VTP'],
  ['J&T Express', 'JT'],
];

// ── Undo ─────────────────────────────────────────────────────────────────

async function undo() {
  const users = await prisma.user.findMany({ where: { id: mine }, select: { id: true } });
  const userIds = users.map((u) => u.id);
  const touched = await prisma.orderItem.findMany({ where: { orderId: mine }, select: { productId: true }, distinct: ['productId'] });

  const r1 = await prisma.productReview.deleteMany({ where: { id: mine } });
  const r2 = await prisma.workshopReview.deleteMany({ where: { id: mine } });
  await prisma.reward.updateMany({ where: { claimedRegistrationId: mine }, data: { status: 'available', claimedRegistrationId: null, claimedAt: null } });
  const regs = await prisma.workshopRegistration.deleteMany({ where: { id: mine } });
  const ws = await prisma.workshop.deleteMany({ where: { id: mine } });
  // What a customer's own account produced after the fact: activation codes
  // generated when an order was opened, and any plant grown from them.
  if (userIds.length) {
    await prisma.virtualPlant.deleteMany({ where: { userId: { in: userIds } } });
    await prisma.redeemCode.deleteMany({ where: { createdByUserId: { in: userIds } } });
  }
  const orders = await prisma.order.deleteMany({ where: { id: mine } });
  await prisma.auditLog.deleteMany({ where: { id: mine, NOT: { id: BACKUP_ID } } });
  const people = await prisma.user.deleteMany({ where: { id: mine } });
  const restored = await restoreBackup();

  // Extra kits and retired book products: gone when nothing else uses them.
  const removed = [];
  const hidden = [];
  for (const name of [...NEW_PRODUCT_NAMES, ...RETIRED_BOOK_NAMES]) {
    for (const p of await prisma.product.findMany({ where: { name }, select: { id: true } })) {
      const used = (await prisma.orderItem.count({ where: { productId: p.id } }))
        + (await prisma.virtualPlant.count({ where: { productId: p.id } }));
      if (used) {
        await prisma.product.update({ where: { id: p.id }, data: { status: 'draft' } });
        hidden.push(name);
      } else {
        await prisma.product.delete({ where: { id: p.id } });
        removed.push(name);
      }
    }
  }
  for (const { productId } of touched) {
    if (await prisma.product.findUnique({ where: { id: productId }, select: { id: true } })) {
      await recomputeProductRating(prisma, productId);
    }
  }

  return { reviews: r1.count, workshopReviews: r2.count, bookings: regs.count, workshops: ws.count, orders: orders.count, users: people.count, removed, hidden, restored };
}

/**
 * Writes back what the last run removed: the old orders with their items, the
 * reviews on them, and the demo customers' old addresses. Then the VIP time
 * and star ratings those rows feed are recomputed, and the copy is dropped.
 */
async function restoreBackup() {
  const row = await prisma.auditLog.findUnique({ where: { id: BACKUP_ID } });
  if (!row) return null;
  const { orders = [], items = [], reviews = [], renamed = [] } = row.metadata || {};
  for (const r of renamed) {
    await prisma.user.updateMany({ where: { id: r.id, email: r.to }, data: { email: r.from } });
  }
  // skipDuplicates: a row already back (a run stopped half-way) is left be.
  if (orders.length) await prisma.order.createMany({ data: orders, skipDuplicates: true });
  if (items.length) await prisma.orderItem.createMany({ data: items, skipDuplicates: true });
  if (reviews.length) await prisma.productReview.createMany({ data: reviews, skipDuplicates: true });
  for (const userId of new Set(orders.map((o) => o.userId))) await recomputeVipUntil(prisma, userId);
  for (const productId of new Set(reviews.map((r) => r.productId))) {
    if (await prisma.product.findUnique({ where: { id: productId }, select: { id: true } })) {
      await recomputeProductRating(prisma, productId);
    }
  }
  await prisma.auditLog.delete({ where: { id: BACKUP_ID } });
  return { orders: orders.length, reviews: reviews.length, renamed };
}

// ── Create ───────────────────────────────────────────────────────────────

/** The six kits on sale. A catalogue that differs stops the run before anything is written. */
async function findKits() {
  const out = {};
  for (const [key, name] of Object.entries(KITS)) {
    const found = await prisma.product.findFirst({ where: { name, category: 'kit', status: 'published' }, orderBy: { id: 'asc' } });
    if (!found) throw new Error(`Không tìm thấy sản phẩm đang bán "${name}" — catalog khác với dự kiến.`);
    out[key] = found;
  }
  return out;
}

/** The monthly and the yearly VIP plan on sale. */
async function findPlans() {
  const plans = await prisma.product.findMany({ where: { category: 'membership', status: 'published' }, orderBy: { id: 'asc' } });
  const month = plans.find((p) => p.membershipDays === 30) || plans.find((p) => /tháng/i.test(p.name));
  const year = plans.find((p) => p.membershipDays === 365) || plans.find((p) => /năm/i.test(p.name));
  if (!month || !year) throw new Error('Không tìm thấy đủ hai gói VIP đang bán (1 tháng và 1 năm) — kiểm tra trang Sản phẩm.');
  return { month, year };
}

async function ensureProducts(kits) {
  const out = {};
  for (const [key, product] of Object.entries(kits)) {
    const pricing = BASE_KIT_PRICES[key];
    out[key] = pricing
      ? await prisma.product.update({ where: { id: product.id }, data: pricing })
      : product;
  }
  const bean = out.bean;
  for (const [key, spec] of Object.entries(NEW_PRODUCTS)) {
    const fields = {
      name: spec.name,
      description: spec.description,
      price: spec.price,
      oldPrice: spec.oldPrice,
      category: spec.kit ? 'kit' : 'book',
      speciesKey: spec.kit ? spec.speciesKey : null,
      smartPriceDelta: spec.kit ? bean?.smartPriceDelta ?? null : null,
      smartIncludes: spec.kit ? bean?.smartIncludes ?? [] : [],
      includes: spec.includes || (bean?.includes || []).map((line) => line.replace(/^Cây đậu/, spec.plantLabel)),
      ageRange: spec.ageRange,
      collection: spec.collection,
      emoji: spec.emoji,
      badge: spec.badge,
      bgColor: spec.bgColor,
      images: spec.images,
      status: 'published',
    };
    const existing = await prisma.product.findFirst({ where: { name: spec.name }, orderBy: { id: 'asc' } });
    out[key] = existing
      ? await prisma.product.update({ where: { id: existing.id }, data: fields })
      : await prisma.product.create({ data: { ...fields, createdAt: vn('10-15 10:00') } });
  }
  return out;
}

const unitPrice = (product, variant) => product.price + (variant === 'smart' ? product.smartPriceDelta || 0 : 0);

async function createOrder(i, [when, cust, lines, opts = {}], products, users, cancelled = false) {
  const label = `${cancelled ? 'cancelled' : 'order'}:${i}`;
  const info = CUSTOMERS[cust];
  const createdAt = vn(when);
  const items = lines.map(([key, qty, variant]) => {
    const product = products[key];
    const kit = product.category === 'kit';
    return {
      productId: product.id,
      qty,
      unitPrice: unitPrice(product, kit ? variant : null),
      variant: kit ? (variant === 'smart' ? 'smart' : 'standard') : null,
    };
  });
  const total = items.reduce((n, it) => n + it.qty * it.unitPrice, 0);
  const base = {
    id: rid(label),
    userId: users[cust].id,
    total,
    shippingName: info[1],
    shippingPhone: phoneOf(cust),
    shippingAddress: `${info[2]}, ${info[3]}`,
    note: opts.note || null,
    createdAt,
    items: { create: items },
  };
  if (cancelled) {
    return prisma.order.create({ data: { ...base, status: 'cancelled', updatedAt: plus(createdAt, 3 * HOUR) } });
  }

  // Money: a transfer the webhook matched within minutes, or one an admin
  // recorded by hand a few hours later (cash, a mistyped reference).
  const paidAt = opts.manual ? plus(createdAt, (3 + jitter(label, 5)) * HOUR) : plus(createdAt, (2 + jitter(label, 24)) * MIN);
  // Handed to the carrier the same afternoon when paid before 13:00 (Vietnam
  // time), otherwise the next morning.
  const local = new Date(paidAt.getTime() + 7 * HOUR);
  const day = local.toISOString().slice(0, 10);
  const minute = String(15 + jitter(`${label}:ship`, 40)).padStart(2, '0');
  const shippedAt = local.getUTCHours() < 13
    ? new Date(`${day}T16:${minute}:00+07:00`)
    : plus(new Date(`${day}T10:${minute}:00+07:00`), DAY);
  const transit = opts.ship ?? info[4];
  const by = opts.by || 'customer';
  const deliveredAt = by === 'auto'
    ? plus(shippedAt, 7 * DAY)
    : plus(shippedAt, transit * DAY + (2 + jitter(`${label}:deliver`, 7)) * HOUR);
  const [carrier, prefix] = CARRIERS[jitter(`${label}:carrier`, CARRIERS.length)];
  const tracking = prefix + createHash('md5').update(`${label}:tracking`).digest('hex').slice(0, 9).toUpperCase();

  return prisma.order.create({
    data: {
      ...base,
      status: 'delivered',
      paidAt,
      shippedAt: past(shippedAt),
      carrier,
      trackingCode: tracking,
      deliveredAt: past(deliveredAt),
      deliveredBy: by,
      updatedAt: past(deliveredAt),
    },
  });
}

/**
 * Clears the shop for the report: every order not made here, and every
 * product review not made here (a review stands on an order). Copies them,
 * and the demo customers' current addresses, into one activity-log row
 * first, so --undo can put them back.
 */
async function clearShop(admin, renamed) {
  const orders = await prisma.order.findMany({ where: { NOT: { id: mine } }, orderBy: { createdAt: 'asc' } });
  const orderIds = orders.map((o) => o.id);
  const items = orderIds.length ? await prisma.orderItem.findMany({ where: { orderId: { in: orderIds } } }) : [];
  const reviews = await prisma.productReview.findMany({ where: { NOT: { id: mine } }, orderBy: { createdAt: 'asc' } });
  const buyers = [...new Set(orders.map((o) => o.userId))];
  const vipBefore = await prisma.user.findMany({
    where: { id: { in: buyers }, vipUntil: { gt: NOW } },
    select: { id: true, name: true },
  });

  await prisma.auditLog.create({
    data: {
      id: BACKUP_ID,
      actorUserId: admin.id,
      action: BACKUP_ACTION,
      targetType: 'Order',
      targetId: 'report-seed',
      // Dates go in as ISO strings, which is also what createMany takes back.
      metadata: JSON.parse(JSON.stringify({
        note: 'Bản sao các đơn và đánh giá đã xoá để tạo dữ liệu báo cáo 20/10–20/11/2026. Chạy scripts/seed-report-data.js --undo để khôi phục.',
        orders,
        items,
        reviews,
        renamed,
      })),
    },
  });

  if (reviews.length) await prisma.productReview.deleteMany({ where: { id: { in: reviews.map((r) => r.id) } } });
  if (orderIds.length) await prisma.order.deleteMany({ where: { id: { in: orderIds } } });
  for (const userId of buyers) await recomputeVipUntil(prisma, userId);
  for (const productId of new Set(reviews.map((r) => r.productId))) await recomputeProductRating(prisma, productId);
  for (const r of renamed) await prisma.user.update({ where: { id: r.id }, data: { email: r.to } });

  const vipAfter = new Set(
    (await prisma.user.findMany({ where: { id: { in: vipBefore.map((u) => u.id) }, vipUntil: { gt: NOW } }, select: { id: true } })).map((u) => u.id),
  );
  return { orders: orders.length, reviews: reviews.length, lostVip: vipBefore.filter((u) => !vipAfter.has(u.id)).map((u) => u.name) };
}

async function createVipOrder(i, [when, cust, plan], plans, users) {
  const product = plans[plan];
  const createdAt = vn(when);
  // Paid by transfer at the checkout; with nothing to post, the payment
  // closes the order (routes/orders.js, settleIfNothingToShip).
  const paidAt = plus(createdAt, (1 + jitter(`vip:${i}`, 6)) * MIN);
  return prisma.order.create({
    data: {
      id: rid(`vip:${i}`),
      userId: users[cust].id,
      status: 'delivered',
      total: product.price,
      shippingName: CUSTOMERS[cust][1],
      shippingPhone: '',
      shippingAddress: VIP_NO_DELIVERY,
      note: VIP_NOTE,
      paidAt,
      createdAt,
      updatedAt: paidAt,
      items: { create: [{ productId: product.id, qty: 1, unitPrice: product.price }] },
    },
  });
}

async function create() {
  // Everything that can stop the run is looked up before anything is written.
  const admin = await prisma.user.findFirst({ where: { role: 'admin', status: 'active' }, orderBy: { createdAt: 'asc' } });
  if (!admin) throw new Error('Không có tài khoản admin đang hoạt động.');
  const kits = await findKits();
  const plans = await findPlans();
  const taken = new Set();
  const emails = {};
  for (const [key, [slug]] of Object.entries(CUSTOMERS)) emails[key] = await freeGmail(slug, taken);
  for (const [key, [slug]] of Object.entries(REGISTERED_ONLY)) emails[key] = await freeGmail(slug, taken);
  const demo = await prisma.user.findMany({
    where: { role: 'customer', email: { endsWith: '@sprouty.local' }, NOT: { id: mine } },
    orderBy: { createdAt: 'asc' },
    select: { id: true, name: true, email: true },
  });
  const renamed = [];
  for (const u of demo) renamed.push({ id: u.id, name: u.name, from: u.email, to: await freeGmail(nameSlug(u.name), taken) });

  const cleared = await clearShop(admin, renamed);
  const products = await ensureProducts(kits);

  // People.
  const passwordHash = await bcrypt.hash(PASSWORD, 12);
  const firstOrder = {};
  for (const [when, cust] of [...ORDERS, ...CANCELLED, ...VIP]) {
    const t = vn(when);
    if (!firstOrder[cust] || t < firstOrder[cust]) firstOrder[cust] = t;
  }
  const users = {};
  for (const [key, [, name]] of Object.entries(CUSTOMERS)) {
    const joined = plus(firstOrder[key], -(20 * MIN + jitter(`join:${key}`, 3 * 24 * 60) * MIN));
    users[key] = await prisma.user.create({
      data: { id: rid(`user:${key}`), email: emails[key], name, passwordHash, role: 'customer', status: 'active', createdAt: joined },
    });
  }
  for (const [key, [, name, when]] of Object.entries(REGISTERED_ONLY)) {
    users[key] = await prisma.user.create({
      data: { id: rid(`user:${key}`), email: emails[key], name, passwordHash, role: 'customer', status: 'active', createdAt: vn(when) },
    });
  }

  const staff = await prisma.user.findMany({
    where: { role: 'employee', status: 'active' },
    orderBy: { createdAt: 'asc' },
  });
  const preferred = ['phuochuynh@gmail.com', 'ngannguyen@gmail.com'];
  const onDuty = [
    ...preferred.map((e) => staff.find((s) => s.email === e)).filter(Boolean),
    ...staff.filter((s) => !preferred.includes(s.email)),
  ].slice(0, 2);

  // Orders and their reviews.
  const orders = [];
  for (const [i, spec] of ORDERS.entries()) orders.push(await createOrder(i, spec, products, users));
  for (const [i, spec] of CANCELLED.entries()) await createOrder(i, spec, products, users, true);

  // VIP Garden, and the date each account's VIP runs until.
  const vipOrders = [];
  for (const [i, spec] of VIP.entries()) vipOrders.push(await createVipOrder(i, spec, plans, users));
  let vipActive = 0;
  for (const key of new Set(VIP.map(([, cust]) => cust))) {
    const until = await recomputeVipUntil(prisma, users[key].id);
    if (until && until > NOW) vipActive += 1;
  }

  let reviewCount = 0;
  let replyNo = 0;
  for (const [i, [, cust, lines]] of ORDERS.entries()) {
    const order = orders[i];
    for (const [key] of lines) {
      const review = REVIEWS[`${i}:${key}`];
      if (!review) throw new Error(`Thiếu đánh giá cho đơn ${i + 1} · ${key}`);
      const [rating, tags, content, days, opts = {}] = review;
      const createdAt = past(plus(order.deliveredAt, days * DAY + (1 + jitter(`review:${i}:${key}`, 10)) * HOUR), 3);
      const replies = opts.reply ?? rating <= 3;
      let reply = null;
      if (replies) {
        if (rating >= 4) reply = REPLIES.good[replyNo++ % REPLIES.good.length];
        else if (tags.includes('Giao hàng chậm')) reply = REPLIES.late;
        else reply = rating <= 2 ? REPLIES.bad : REPLIES.mid;
      }
      await prisma.productReview.create({
        data: {
          id: rid(`review:${i}:${key}`),
          productId: products[key].id,
          userId: users[cust].id,
          orderId: order.id,
          rating,
          tags,
          content,
          anonymous: Boolean(opts.anonymous),
          reply,
          repliedAt: reply ? past(plus(createdAt, (2 + jitter(`reply:${i}:${key}`, 18)) * HOUR), 1) : null,
          repliedById: reply ? admin?.id ?? null : null,
          createdAt,
          updatedAt: createdAt,
        },
      });
      reviewCount += 1;
    }
  }
  for (const p of Object.values(products)) await recomputeProductRating(prisma, p.id);

  // "Mua 3 tặng 1": the customers who bought three kits earn their seat,
  // dated the day the third kit was paid for rather than today.
  const kitIds = new Set(Object.values(products).filter((p) => p.category === 'kit').map((p) => p.id));
  for (const [key, u] of Object.entries(users)) {
    await syncWorkshopRewards(prisma, u.id);
    let units = 0;
    let milestone = 0;
    for (const [i, [, cust, lines]] of ORDERS.entries()) {
      if (cust !== key) continue;
      units += lines.filter(([k]) => kitIds.has(products[k].id)).reduce((n, [, qty]) => n + qty, 0);
      while (units >= (milestone + 1) * 3) {
        milestone += 1;
        await prisma.reward.updateMany({
          where: { userId: u.id, type: 'free_workshop', milestone },
          data: { createdAt: orders[i].paidAt },
        });
      }
    }
  }

  // Operational audit trail matching the 2-stream orders, monthly VIP renewals, and review replies.
  const auditRows = [];
  const staffPool = staff.length ? staff : [admin];
  const admins = await prisma.user.findMany({ where: { role: 'admin', status: 'active' }, orderBy: { createdAt: 'asc' } });
  const adminPool = admins.length ? admins : [admin];

  for (const [i, [, cust, lines, opts = {}]] of ORDERS.entries()) {
    const order = orders[i];
    const buyer = users[cust];
    const handler = staffPool[i % staffPool.length];
    const itemNames = lines.map(([k, q]) => `${products[k].name}${q > 1 ? ` ×${q}` : ''}`).join(', ');
    if (opts.manual) {
      auditRows.push({
        id: rid(`audit:order-paid:${i}`),
        actorUserId: admin.id,
        action: 'order.marked_paid',
        targetType: 'Order',
        targetId: order.id,
        metadata: { amount: order.total, items: itemNames, method: 'Xác nhận thủ công' },
        createdAt: order.paidAt,
      });
    } else {
      auditRows.push({
        id: rid(`audit:order-paid:${i}`),
        actorUserId: buyer.id,
        action: 'payment.received',
        targetType: 'Order',
        targetId: order.id,
        metadata: { amount: order.total, items: itemNames, provider: 'SePay QR' },
        createdAt: order.paidAt,
      });
    }
    auditRows.push({
      id: rid(`audit:order-ship:${i}`),
      actorUserId: handler.id,
      action: 'order.status.updated',
      targetType: 'Order',
      targetId: order.id,
      metadata: { from: 'processing', to: 'shipped', carrier: order.carrier, trackingCode: order.trackingCode },
      createdAt: order.shippedAt,
    });
    if (order.deliveredBy === 'staff') {
      auditRows.push({
        id: rid(`audit:order-deliver:${i}`),
        actorUserId: handler.id,
        action: 'order.status.updated',
        targetType: 'Order',
        targetId: order.id,
        metadata: { from: 'shipped', to: 'delivered', note: 'Xác nhận giao thành công' },
        createdAt: order.deliveredAt,
      });
    } else if (order.deliveredBy === 'customer') {
      auditRows.push({
        id: rid(`audit:order-deliver:${i}`),
        actorUserId: buyer.id,
        action: 'order.received',
        targetType: 'Order',
        targetId: order.id,
        metadata: { items: itemNames },
        createdAt: order.deliveredAt,
      });
    }
  }

  for (const [i, [, cust]] of VIP.entries()) {
    const order = vipOrders[i];
    const buyer = users[cust];
    const isRenewal = i >= 8;
    auditRows.push({
      id: rid(`audit:vip-checkout:${i}`),
      actorUserId: buyer.id,
      action: 'membership.checkout',
      targetType: 'Order',
      targetId: order.id,
      metadata: { plan: plans.month.name, amount: order.total, renewal: isRenewal },
      createdAt: order.createdAt,
    });
    auditRows.push({
      id: rid(`audit:vip-paid:${i}`),
      actorUserId: buyer.id,
      action: 'payment.received',
      targetType: 'Order',
      targetId: order.id,
      metadata: { plan: plans.month.name, amount: order.total, provider: 'SePay QR', renewal: isRenewal },
      createdAt: order.paidAt,
    });
  }

  const seededReplies = await prisma.productReview.findMany({
    where: { id: mine, reply: { not: null }, repliedAt: { not: null } },
    select: { id: true, productId: true, rating: true, repliedAt: true },
  });
  const productNameById = new Map(Object.values(products).map((p) => [p.id, p.name]));
  for (const [idx, rv] of seededReplies.entries()) {
    const responder = adminPool[idx % adminPool.length];
    auditRows.push({
      id: rid(`audit:review-reply:${rv.id}`),
      actorUserId: responder.id,
      action: 'review.reply',
      targetType: 'ProductReview',
      targetId: rv.id,
      metadata: { product: productNameById.get(rv.productId) || '', rating: rv.rating },
      createdAt: rv.repliedAt,
    });
  }
  if (auditRows.length) await prisma.auditLog.createMany({ data: auditRows, skipDuplicates: true });

  // Workshop revenue is excluded from this 2-stream report (Shop Kits + Monthly VIP only).
  const seats = 0;
  const came = 0;

  const revenue = orders.reduce((n, o) => n + o.total, 0);
  const vip = {
    orders: vipOrders.length,
    month: VIP.filter(([, , plan]) => plan === 'month').length,
    year: VIP.filter(([, , plan]) => plan === 'year').length,
    revenue: vipOrders.reduce((n, o) => n + o.total, 0),
    active: vipActive,
    plans: `${plans.month.name} ${plans.month.price.toLocaleString('vi-VN')}đ`,
  };
  return {
    products, orders: orders.length, reviews: reviewCount, revenue, seats, came, staff: onDuty.map((s) => s.name),
    vip, cleared, renamed, users,
  };
}

async function main() {
  const removed = await undo();
  if (UNDO) {
    console.log('Đã gỡ dữ liệu báo cáo:');
    console.log(`  ${removed.orders} đơn, ${removed.reviews} đánh giá sản phẩm, ${removed.users} khách mẫu`);
    console.log(`  ${removed.workshops} workshop, ${removed.bookings} lượt đăng ký, ${removed.workshopReviews} đánh giá workshop`);
    if (removed.removed.length) console.log(`  Đã xoá sản phẩm: ${removed.removed.join(', ')}`);
    if (removed.hidden.length) console.log(`  Chuyển về nháp (vẫn còn đơn khác): ${removed.hidden.join(', ')}`);
    if (removed.restored) {
      console.log(`  Đã khôi phục ${removed.restored.orders} đơn cũ và ${removed.restored.reviews} đánh giá đi kèm`);
      for (const r of removed.restored.renamed) console.log(`  Trả lại email: ${r.to} → ${r.from}`);
    }
    return;
  }

  const made = await create();
  const onSale = await prisma.product.count({ where: { status: 'published', category: { not: 'membership' } } });
  const money = (n) => `${n.toLocaleString('vi-VN')}đ`;
  console.log('\nĐã tạo dữ liệu báo cáo 20/10 → 20/11/2026.');
  console.log(`  Đã xoá ${made.cleared.orders} đơn cũ và ${made.cleared.reviews} đánh giá trên các đơn đó (bản sao nằm trong Nhật ký hoạt động; --undo khôi phục)`);
  if (made.cleared.lostVip.length) console.log(`  Hết VIP vì đơn VIP/quà tặng VIP đã xoá: ${made.cleared.lostVip.join(', ')}`);
  console.log(`  Sản phẩm đang bán: ${onSale} (thêm ${NEW_PRODUCT_NAMES.join(', ')})`);
  console.log(`  ${made.orders} đơn mua cây & sản phẩm đã thanh toán, đã giao · doanh thu ${money(made.revenue)} · ${CANCELLED.length} đơn huỷ`);
  console.log(`  ${made.vip.orders} đơn VIP (${made.vip.month} gói tháng, ${made.vip.year} gói năm — ${made.vip.plans}) · doanh thu ${money(made.vip.revenue)} · ${made.vip.active} khách còn VIP hôm nay`);
  console.log(`  Tổng doanh thu: ${money(made.revenue + made.vip.revenue)}`);
  console.log(`  ${made.reviews} đánh giá sản phẩm (mỗi đơn đều có)`);
  console.log('  Workshop: không tạo doanh thu workshop (chỉ tính 2 nguồn: Bộ Kit & Gói VIP tháng)');
  console.log(`\n${Object.keys(CUSTOMERS).length} khách mẫu · mật khẩu ${PASSWORD}:`);
  const vipBuyers = new Set(VIP.map(([, cust]) => cust));
  for (const [key, u] of Object.entries(made.users)) {
    console.log(`  ${u.email.padEnd(34)} ${u.name}${vipBuyers.has(key) ? ' · VIP' : ''}`);
  }
  if (made.renamed.length) {
    console.log('\nKhách demo có sẵn đổi sang email mới (mật khẩu giữ nguyên):');
    for (const r of made.renamed) console.log(`  ${r.from.padEnd(30)} → ${r.to}  ${r.name}`);
  }
  console.log('\nGỡ toàn bộ và khôi phục như cũ: node scripts/seed-report-data.js --undo');
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
