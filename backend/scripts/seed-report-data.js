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

/** The four this script puts on sale, taking the shop from six to ten. */
const NEW_PRODUCTS = {
  herb: {
    name: 'Rau Thơm Mix',
    description: 'Gieo hỗn hợp hạt húng quế, tía tô và rau mùi, theo dõi từng lá non trên web và hái rau thơm thật sau vài tuần — bộ dễ trồng nhất cho bé lần đầu làm vườn.',
    price: 140000, oldPrice: 180000, kit: true, speciesKey: 'herb', plantLabel: 'Rau thơm',
    ageRange: '4–10 tuổi', collection: 'Bộ khởi đầu', emoji: '🌿', badge: 'new', bgColor: '#F0FDF4',
    images: KIT_PHOTOS,
  },
  mystery: {
    name: 'Hạt Mầm Bí Ẩn',
    description: 'Một gói hạt giấu tên lấy từ các loại cây của Sprouty: bé gieo, chăm và tự đoán xem đó là cây gì khi lá thật xuất hiện. Kèm thẻ gợi ý để cả nhà cùng đoán.',
    price: 130000, oldPrice: null, kit: true, speciesKey: null, plantLabel: 'Cây bí ẩn',
    ageRange: '4–10 tuổi', collection: 'Bộ khởi đầu', emoji: '🌱', badge: null, bgColor: '#FEF5EA',
    images: [KIT_PHOTOS[1], KIT_PHOTOS[0]],
  },
  storybook: {
    name: 'Sách Tranh: Hành Trình Của Hạt Mầm',
    description: 'Truyện tranh kể chuyện một hạt mầm nhỏ đi tìm nắng, nước và đất — giúp bé hiểu cây lớn lên thế nào trước khi tự tay gieo hạt.',
    price: 95000, oldPrice: null, kit: false,
    ageRange: '3–8 tuổi', collection: 'Sách & sổ tay', emoji: '📖', badge: null, bgColor: '#FFFBEB',
    includes: ['Truyện tranh in màu khổ lớn', 'Câu hỏi gợi mở cuối sách', 'Trang tô màu hạt mầm'],
    images: ['/assets/images/sprouty-icons/Tree.png'],
  },
  notebook: {
    name: 'Sổ Tay Nhà Vườn Nhí',
    description: 'Sổ để bé ghi chiều cao cây mỗi tuần, vẽ lá, dán ảnh và đánh dấu các mốc nảy mầm — tập thói quen quan sát như một nhà khoa học nhỏ.',
    price: 79000, oldPrice: null, kit: false,
    ageRange: '5–12 tuổi', collection: 'Sách & sổ tay', emoji: '📒', badge: null, bgColor: '#F0FDF4',
    includes: ['Bảng theo dõi chiều cao theo tuần', 'Ô vẽ lá và dán ảnh', 'Trang ghi các mốc nảy mầm'],
    images: ['/assets/images/sprouty-icons/MyTree.png'],
  },
};
const NEW_PRODUCT_NAMES = Object.values(NEW_PRODUCTS).map((p) => p.name);

// ── The customers ────────────────────────────────────────────────────────

const HCM = 'TP Hồ Chí Minh';
const CUSTOMERS = {
  c01: ['nhung.nguyen', 'Nguyễn Thị Hồng Nhung', '15 Nguyễn Thị Thập, Phường Tân Mỹ', HCM, 1],
  c02: ['quan.tran', 'Trần Minh Quân', '72 Xô Viết Nghệ Tĩnh, Phường Gia Định', HCM, 1],
  c03: ['yen.le', 'Lê Hoàng Yến', '18 Võ Văn Ngân, Phường Thủ Đức', HCM, 2],
  c04: ['huy.phamquoc', 'Phạm Quốc Huy', '36 Trần Thái Tông, Phường Cầu Giấy', 'Hà Nội', 3],
  c05: ['tam.do', 'Đỗ Thanh Tâm', '120 Nam Kỳ Khởi Nghĩa, Phường Xuân Hoà', HCM, 1],
  c06: ['han.vo', 'Võ Ngọc Hân', '54 Lê Duẩn, Phường Hải Châu', 'Đà Nẵng', 3],
  c07: ['thu.bui', 'Bùi Anh Thư', '9 Phan Đăng Lưu, Phường Phú Nhuận', HCM, 1],
  c08: ['bao.huynh', 'Huỳnh Gia Bảo', '215 Ba Tháng Hai, Phường Hoà Hưng', HCM, 1],
  c09: ['linh.dang', 'Đặng Mỹ Linh', '33 Quang Trung, Phường Gò Vấp', HCM, 2],
  c10: ['phuc.ngo', 'Ngô Văn Phúc', '88 Phạm Văn Thuận, Phường Trấn Biên', 'Đồng Nai', 1],
  c11: ['thao.mai', 'Mai Phương Thảo', '12 Tây Sơn, Phường Đống Đa', 'Hà Nội', 3],
  c12: ['oanh.phan', 'Phan Thị Kim Oanh', '45 Cộng Hoà, Phường Tân Sơn Hoà', HCM, 1],
  c13: ['ducanh.truong', 'Trương Đức Anh', '27 Trần Hưng Đạo, Phường Ninh Kiều', 'Cần Thơ', 2],
  c14: ['ha.ly', 'Lý Thu Hà', '61 Nguyễn Văn Cừ, Phường Long Biên', 'Hà Nội', 3],
  c15: ['diep.ho', 'Hồ Ngọc Diệp', '7 Lê Thánh Tôn, Phường Bến Thành', HCM, 1],
  c16: ['dang.vu', 'Vũ Hải Đăng', '102 Huỳnh Tấn Phát, Phường Tân Thuận', HCM, 1],
  c17: ['ngoc.chau', 'Châu Bảo Ngọc', '19 Thùy Vân, Phường Vũng Tàu', HCM, 4],
  c18: ['long.duong', 'Dương Thành Long', '40 Tô Hiệu, Phường Lê Chân', 'Hải Phòng', 3],
  c19: ['khoi.ta', 'Tạ Minh Khôi', '25 Yersin, Phường Thủ Dầu Một', HCM, 2],
  c20: ['mai.lam', 'Lâm Tuyết Mai', '160 Tên Lửa, Phường Bình Tân', HCM, 1],
  c21: ['nam.nguyenhoang', 'Nguyễn Hoàng Nam', '8 Trần Não, Phường An Khánh', HCM, 1],
  c22: ['quynh.kieu', 'Kiều Diễm Quỳnh', '66 Trần Phú, Phường Nha Trang', 'Khánh Hoà', 3],
  c23: ['thanh.dinh', 'Đinh Công Thành', '14 Lê Lợi, Phường Thuận Hoá', 'Huế', 3],
  c24: ['lananh.to', 'Tô Thị Lan Anh', '230 Trần Hưng Đạo, Phường Chợ Lớn', HCM, 1],
  c25: ['hung.ha', 'Hà Gia Hưng', '5 Quảng An, Phường Tây Hồ', 'Hà Nội', 3],
  c26: ['vy.luu', 'Lưu Khánh Vy', '91 Phạm Thế Hiển, Phường Chánh Hưng', HCM, 1],
};
const phoneOf = (key) => `09123456${String(9 + Number(key.slice(1))).padStart(2, '0')}`;

/** "Nguyễn Thị Hồng Nhung" → "hongnhung.nguyen": given name, family name, no accents. */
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
  return `${given}.${words[0]}`;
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
  ['10-20 09:12', 'c01', [['tomato', 1]]],
  ['10-20 20:41', 'c02', [['bean', 1, 'smart']]],
  ['10-21 08:05', 'c03', [['sunflower', 1], ['storybook', 1]]],
  ['10-22 12:30', 'c05', [['bean', 2]], { note: 'Mua cho 2 bé sinh đôi, shop gói riêng từng bộ giúp mình nhé.' }],
  ['10-23 19:55', 'c04', [['carrot', 1]], { manual: true }],
  ['10-24 21:10', 'c06', [['herb', 1, 'smart']]],
  ['10-25 10:20', 'c07', [['corn', 1]], { by: 'staff' }],
  ['10-25 16:45', 'c08', [['pepper', 1], ['notebook', 1]]],
  ['10-26 09:00', 'c09', [['mystery', 1]]],
  ['10-27 22:15', 'c11', [['tomato', 1, 'smart']]],
  ['10-28 07:40', 'c12', [['carrot', 3]], { note: 'Nhà có 3 bé, mỗi bé một bộ ạ.' }],
  ['10-29 13:05', 'c13', [['sunflower', 1, 'smart']]],
  ['10-30 20:20', 'c01', [['herb', 1]], { by: 'auto' }],
  ['10-31 11:11', 'c14', [['storybook', 1]], { by: 'staff' }],
  ['11-01 09:30', 'c15', [['bean', 1], ['carrot', 1]]],
  ['11-01 15:50', 'c16', [['corn', 1, 'smart']]],
  ['11-02 10:05', 'c17', [['mystery', 1]], { manual: true }],
  ['11-03 18:30', 'c05', [['sunflower', 1]]],
  ['11-04 21:45', 'c19', [['pepper', 1, 'smart']], { ship: 5 }],
  ['11-05 08:25', 'c20', [['tomato', 1]]],
  ['11-06 19:00', 'c21', [['bean', 1]], { by: 'staff' }],
  ['11-07 14:15', 'c02', [['notebook', 1]]],
  ['11-08 09:50', 'c22', [['herb', 1]]],
  ['11-08 20:35', 'c08', [['corn', 1]], { by: 'auto' }],
  ['11-09 11:40', 'c23', [['carrot', 1, 'smart']]],
  ['11-10 16:10', 'c03', [['mystery', 1]]],
  ['11-11 20:00', 'c24', [['sunflower', 2]], { note: 'Quà sinh nhật cho 2 cháu, nhờ shop kèm thiệp chúc mừng nếu có ạ.' }],
  ['11-12 10:30', 'c25', [['tomato', 1, 'smart'], ['notebook', 1]]],
  ['11-13 19:20', 'c12', [['storybook', 1]], { by: 'staff' }],
  ['11-14 08:45', 'c26', [['bean', 1]], { manual: true }],
  ['11-15 21:05', 'c15', [['herb', 1]]],
  ['11-17 12:00', 'c10', [['pepper', 1]]],
  ['11-18 20:50', 'c18', [['corn', 1]]],
  ['11-20 09:35', 'c20', [['mystery', 1, 'smart']]],
];

/** Placed and never paid; the customers came back and ordered again. */
const CANCELLED = [
  ['10-29 10:00', 'c10', [['pepper', 2]]],
  ['11-09 22:10', 'c18', [['sunflower', 1, 'smart']]],
];

/**
 * VIP Garden: 20 of the 26 buy a plan through the VIP checkout, most a few
 * days after their first kit. [when (VN), customer, 'month' | 'year']
 * Monthly plans bought in October have run out by now, as they would have.
 */
const VIP = [
  ['10-21 07:50', 'c02', 'month'],
  ['10-22 21:30', 'c01', 'year'],
  ['10-23 09:15', 'c05', 'year'],
  ['10-25 20:10', 'c03', 'month'],
  ['10-26 22:05', 'c06', 'month'],
  ['10-27 19:25', 'c08', 'year'],
  ['10-28 12:40', 'c07', 'month'],
  ['10-29 21:20', 'c11', 'month'],
  ['10-30 08:55', 'c09', 'month'],
  ['11-01 20:45', 'c13', 'month'],
  ['11-02 10:35', 'c12', 'year'],
  ['11-03 22:10', 'c16', 'year'],
  ['11-04 07:30', 'c15', 'month'],
  ['11-06 13:20', 'c19', 'month'],
  ['11-08 20:05', 'c20', 'month'],
  ['11-09 09:45', 'c21', 'year'],
  ['11-12 18:50', 'c23', 'month'],
  ['11-14 22:30', 'c24', 'year'],
  ['11-16 08:10', 'c26', 'month'],
  ['11-19 21:15', 'c18', 'month'],
];
// What the VIP checkout writes on its orders (routes/membership.js).
const VIP_NOTE = 'vip.checkout';
const VIP_NO_DELIVERY = 'Gói thành viên VIP Garden — tự động nâng cấp tài khoản, không giao hàng.';

// One review per order and product: [stars, tags, text, days after delivery, options]
// options: reply (default true from 3★ down, otherwise as given), anonymous.
const REVIEWS = {
  '0:tomato': [5, ['Bé rất thích', 'Hạt nảy mầm tốt', 'Cây 3D sinh động'], 'Bé nhà mình 6 tuổi, ngày nào đi học về cũng chạy ra xem chậu cà chua. Hạt lên mầm sau 5 ngày, cây 3D trên web cũng lớn theo nên bé rất hào hứng. Hướng dẫn từng bước rõ ràng, mẹ không phải đọc giúp nhiều.', 7, { reply: true }],
  '1:bean': [5, ['Cây 3D sinh động', 'Hướng dẫn dễ hiểu', 'Đáng tiền'], 'Mua bản Smart có cảm biến độ ẩm, bé tự xem số trên web rồi biết khi nào cần tưới. Đậu leo lớn rất nhanh, hai tuần đã leo lên giàn. Đáng tiền hơn mình nghĩ.', 16, { reply: true }],
  '2:sunflower': [5, ['Bé rất thích', 'Đóng gói cẩn thận'], 'Hộp đóng gói đẹp, có thẻ Plant Buddy dễ thương. Bé tự vẽ lên chậu rồi gieo hạt, giờ cây hướng dương đã cao gần 20cm.', 20, { reply: true }],
  '2:storybook': [4, ['Hướng dẫn dễ hiểu', 'Bé rất thích'], 'Sách tranh màu đẹp, chữ to dễ đọc, bé 5 tuổi nghe mẹ đọc là hiểu hạt nảy mầm thế nào. Mong sách dày thêm vài trang nữa.', 4],
  '3:bean': [5, ['Đóng gói cẩn thận', 'Giao hàng nhanh', 'Bé rất thích'], 'Shop gói riêng 2 bộ đúng như mình dặn. Hai bé thi nhau xem cây của ai cao hơn, cả nhà vui lắm.', 6, { reply: true }],
  '4:carrot': [4, ['Hướng dẫn dễ hiểu', 'Cây 3D sinh động'], 'Cà rốt lên mầm hơi chậm (khoảng 9 ngày) nhưng thẻ hướng dẫn đã dặn trước nên bé không nản. Phần theo dõi củ phình trên web làm rất hay.', 11, { reply: true }],
  '5:herb': [5, ['Cây 3D sinh động', 'Hạt nảy mầm tốt', 'Đáng tiền'], 'Rau thơm mọc dày, tuần thứ ba đã hái được vài lá húng bỏ vào canh. Bé tự hào lắm vì "rau con trồng". Cảm biến báo độ ẩm khá chính xác.', 22, { reply: true }],
  '6:corn': [5, ['Bé rất thích', 'Hướng dẫn dễ hiểu'], 'Bắp lên nhanh, cây thẳng và khoẻ. Bé học được cách đọc nhiệt độ, độ ẩm trên trang web, cô giáo ở lớp còn khen.', 9],
  '7:pepper': [4, ['Cây 3D sinh động', 'Hướng dẫn dễ hiểu'], 'Gieo 4 hạt lên 3 cây, cây ớt khoẻ. Bé thích nhất phần tự thụ phấn trên web. Trừ 1 sao vì trời lạnh hạt lên hơi chậm.', 10],
  '7:notebook': [5, ['Đáng tiền', 'Bé rất thích'], 'Sổ có ô dán ảnh, ô vẽ lá và bảng ghi chiều cao từng tuần. Bé ghi chép đều đặn, tập được thói quen quan sát.', 12],
  '8:mystery': [5, ['Bé rất thích', 'Hạt nảy mầm tốt'], 'Ý tưởng hạt bí ẩn quá hay! Bé đoán mãi tới khi ra lá thật mới biết là cây gì. Cả nhà cùng đoán rất vui.', 12, { reply: true }],
  '9:tomato': [4, ['Cây 3D sinh động', 'Đáng tiền'], 'Bản Smart dùng ổn, kết nối nhanh. Mình trừ 1 sao vì phần hướng dẫn gắn cảm biến hơi ngắn, phải xem video mới làm được.', 3, { reply: true, anonymous: true }],
  '10:carrot': [5, ['Đóng gói cẩn thận', 'Bé rất thích', 'Đáng tiền'], 'Mua 3 bộ cho 3 bé, mỗi đứa một chậu, giờ ban công như vườn rau mini. Mua 3 còn được tặng một suất workshop nữa, rất đáng.', 8, { reply: true }],
  '11:sunflower': [5, ['Giao hàng nhanh', 'Cây 3D sinh động'], 'Giao về Cần Thơ chỉ 2 ngày. Hướng dương lớn nhanh, tối nào bé cũng so cây thật với cây 3D trên web.', 14, { reply: true }],
  '12:herb': [5, ['Hạt nảy mầm tốt', 'Hướng dẫn dễ hiểu'], 'Mua thêm bộ thứ hai sau bộ cà chua. Rau thơm dễ trồng hơn, hợp với bé nhỏ. Sẽ còn ủng hộ shop.', 10],
  '13:storybook': [5, ['Bé rất thích', 'Đáng tiền'], 'Tranh vẽ dễ thương, câu chuyện hạt mầm đi tìm nắng làm bé nhớ cả tuần. Tối nào cũng đòi đọc lại.', 5, { reply: true }],
  '14:bean': [5, ['Hạt nảy mầm tốt', 'Giao hàng nhanh'], 'Đậu nảy mầm chỉ sau 3 ngày, bé ngạc nhiên lắm. Giao hàng nhanh, hộp không móp.', 5],
  '14:carrot': [4, ['Hướng dẫn dễ hiểu'], 'Cà rốt cần kiên nhẫn hơn đậu, nhưng thẻ hướng dẫn chia mốc ngày rõ ràng nên bé vẫn theo được.', 12],
  '15:corn': [5, ['Cây 3D sinh động', 'Đáng tiền', 'Hướng dẫn dễ hiểu'], 'Con trai 8 tuổi mê vụ cảm biến, sáng nào cũng mở web xem biểu đồ độ ẩm. Một món quà vừa chơi vừa học.', 9, { reply: true }],
  '16:mystery': [4, ['Bé rất thích'], 'Bé rất thích trò đoán cây. Giao về Vũng Tàu mất 4 ngày, hơi lâu một chút.', 6, { reply: true }],
  '17:sunflower': [5, ['Bé rất thích', 'Hướng dẫn dễ hiểu'], 'Lần thứ hai mua ở Sprouty. Lần này bé tự gieo hạt không cần mẹ giúp, nhìn bé tự lập mà vui.', 5],
  '18:pepper': [3, ['Giao hàng chậm', 'Hướng dẫn dễ hiểu'], 'Hàng giao trễ hơn hẹn 2 ngày. Cây thì phát triển tốt, cảm biến chạy ổn.', 7, { anonymous: true }],
  '19:tomato': [5, ['Bé rất thích', 'Hạt nảy mầm tốt', 'Cây 3D sinh động'], 'Chậu cà chua lên đều, bé đặt tên cây là "Đỏ Đỏ" và kể cho cả lớp nghe. Cảm ơn Sprouty!', 8, { reply: true }],
  '20:bean': [5, ['Đóng gói cẩn thận', 'Đáng tiền'], 'Giá hợp lý cho một bộ đầy đủ: hạt, viên đất nén, màu vẽ chậu, thẻ mốc chăm cây. Bé chơi được cả tháng.', 6],
  '21:notebook': [4, ['Đáng tiền'], 'Sổ đẹp, giấy dày. Nếu có thêm sticker trang trí thì bé sẽ còn thích hơn nữa.', 3, { reply: true }],
  '22:herb': [5, ['Hạt nảy mầm tốt', 'Giao hàng nhanh'], 'Rau thơm mọc xanh tốt ở ban công. Sáng nào bé cũng ra ngửi lá húng.', 8],
  '23:corn': [5, ['Bé rất thích', 'Đáng tiền'], 'Mua lần hai cho bé anh. Bắp cao nhanh, hai anh em so cây suốt.', 5],
  '24:carrot': [4, ['Cây 3D sinh động', 'Hướng dẫn dễ hiểu'], 'Bản Smart đắt hơn nhưng bé học được nhiều về độ ẩm đất qua cảm biến. Mầm lên hơi lâu, giờ đã có lá thật.', 9, { reply: true }],
  '25:mystery': [5, ['Bé rất thích'], 'Lần này mua hạt bí ẩn, hoá ra là cây đậu! Bé đoán đúng nên vui lắm.', 10],
  '26:sunflower': [5, ['Đóng gói cẩn thận', 'Bé rất thích'], 'Shop có kèm thiệp viết tay đúng như mình nhờ. Hai cháu nhận quà thích lắm.', 2, { reply: true }],
  '27:tomato': [5, ['Cây 3D sinh động', 'Hạt nảy mầm tốt'], 'Cảm biến gắn dễ, web hiện nhiệt độ và độ ẩm liên tục. Cây lên đều, đã có 4 lá thật.', 8, { reply: true }],
  '27:notebook': [3, ['Chưa đáng tiền'], 'Sổ ổn nhưng hơi mỏng so với giá. Nên bán kèm với bộ kit thì hợp lý hơn.', 4, { anonymous: true }],
  '28:storybook': [5, ['Bé rất thích'], 'Ba bé tranh nhau nghe kể chuyện hạt mầm. Hình minh hoạ đẹp, giấy tốt.', 4],
  '29:bean': [2, ['Hộp bị móp, hư hỏng', 'Thiếu đồ trong hộp'], 'Hộp giao tới bị móp một góc, thiếu 1 viên đất nén. Mình đã nhắn shop, mong được gửi bù.', 1],
  '30:herb': [5, ['Hạt nảy mầm tốt', 'Hướng dẫn dễ hiểu'], 'Bộ thứ ba của nhà mình rồi. Rau thơm hợp trồng trong nhà, lên đều và nhanh.', 6],
  '31:pepper': [5, ['Giao hàng nhanh', 'Bé rất thích'], 'Lần trước lỡ đặt nhầm số lượng nên huỷ, lần này đặt lại 1 bộ. Giao về Biên Hoà rất nhanh, bé mong từng ngày để thấy trái ớt đầu tiên.', 3],
  '32:corn': [5, ['Bé rất thích', 'Đóng gói cẩn thận'], 'Đặt lại bản thường sau khi huỷ đơn trước, shop hỗ trợ nhanh. Hàng về Hải Phòng sau 3 ngày, cây lên đều.', 3, { reply: true }],
  '33:mystery': [5, ['Cây 3D sinh động', 'Bé rất thích'], 'Mua thêm hạt bí ẩn bản Smart. Bé hồi hộp chờ từng ngày để biết cây gì.', 2],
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
  title: 'Vườn Rau Mầm Cuối Tuần',
  description: 'Bé gieo hạt rau mầm vào khay, tự vẽ trang trí chậu và làm thí nghiệm nhỏ về ánh sáng và nước. Mỗi bé mang về một khay rau mầm và một thẻ nhật ký cây để chăm tiếp ở nhà.',
  imageUrl: '/assets/images/workshop/2.jpg',
  dateTime: vn('11-14 15:00'),
  endTime: vn('11-14 17:00'),
  capacity: 24,
  ageRange: '4–9 tuổi',
  price: 150000,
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
  const people = await prisma.user.deleteMany({ where: { id: mine } });
  const restored = await restoreBackup();

  // The four products: gone when nothing else was sold with them.
  const removed = [];
  const hidden = [];
  for (const name of NEW_PRODUCT_NAMES) {
    for (const p of await prisma.product.findMany({ where: { name }, select: { id: true } })) {
      const used = await prisma.orderItem.count({ where: { productId: p.id } });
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
  const out = { ...kits };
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

  const staff = await prisma.user.findMany({
    where: { role: 'employee', status: 'active' },
    orderBy: { createdAt: 'asc' },
  });
  const preferred = ['ha.nguyen@sprouty.local', 'khoa.tran@sprouty.local'];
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

  // The workshop and its register.
  const venue = (await prisma.workshop.findFirst({
    where: { status: 'published', NOT: { id: mine } },
    orderBy: { dateTime: 'desc' },
    select: { location: true, address: true },
  })) || { location: 'Sprouty Studio – TP.HCM', address: null };
  const workshop = await prisma.workshop.create({
    data: {
      id: rid('workshop'),
      ...WORKSHOP,
      location: venue.location,
      address: venue.address,
      status: 'published',
      createdAt: vn('10-28 09:00'),
    },
  });
  if (onDuty.length) {
    await prisma.workshopStaff.createMany({
      data: onDuty.map((s) => ({ workshopId: workshop.id, userId: s.id, assignedAt: vn('10-28 09:05') })),
    });
  }

  let seats = 0;
  let came = 0;
  for (const [n, [family, kids, ages, pay, booked, checkIn, attended, opts = {}]] of BOOKINGS.entries()) {
    const guest = Array.isArray(family);
    const user = guest ? null : users[family];
    const info = guest ? null : CUSTOMERS[family];
    const bookedAt = vn(booked);
    const inAt = checkIn ? vn(`11-14 ${checkIn}`) : null;
    const amount = pay === 'reward' ? 0 : kids * WORKSHOP.price;
    const paidAt = opts.cancelled || pay === 'reward'
      ? null
      : pay === 'online' ? plus(bookedAt, (3 + jitter(`book:${n}`, 15)) * MIN) : inAt;
    const registration = await prisma.workshopRegistration.create({
      data: {
        id: rid(`booking:${n}`),
        workshopId: workshop.id,
        userId: user?.id ?? null,
        guestName: guest ? family[0] : info[1],
        guestPhone: guest ? family[1] : phoneOf(family),
        guestEmail: guest ? null : user.email,
        childAge: ages,
        childCount: kids,
        note: opts.note || null,
        status: opts.cancelled ? 'cancelled' : paidAt || pay === 'reward' ? 'confirmed' : 'pending',
        paymentMethod: pay === 'onsite' ? 'onsite' : 'online',
        amount,
        paidAt,
        checkedInAt: inAt,
        checkedInByUserId: inAt && onDuty.length ? onDuty[n % onDuty.length].id : null,
        attendedCount: inAt ? attended : null,
        createdAt: bookedAt,
      },
    });
    if (!opts.cancelled) {
      seats += kids;
      came += attended;
    }
    if (pay === 'reward') {
      const reward = await prisma.reward.findFirst({ where: { userId: user.id, type: 'free_workshop', status: 'available' }, orderBy: { milestone: 'asc' } });
      if (reward) {
        await prisma.reward.update({ where: { id: reward.id }, data: { status: 'claimed', claimedRegistrationId: registration.id, claimedAt: bookedAt } });
      }
    }
    const said = !guest && WORKSHOP_REVIEWS[family];
    if (said && inAt) {
      const [rating, tags, content] = said;
      const at = past(plus(WORKSHOP.endTime, (5 + jitter(`wreview:${n}`, 60)) * HOUR), 3);
      // Most get an answer; two good ones are still waiting, as on a real board.
      const reply = n === 1 || n === 4
        ? null
        : rating >= 4
          ? 'Cảm ơn anh/chị đã đưa bé đến workshop của Sprouty! Cả đội rất vui khi bé có một buổi học vui vẻ. Hẹn gặp lại bé ở những buổi tiếp theo nhé!'
          : 'Cảm ơn anh/chị đã góp ý! Sprouty ghi nhận và sẽ chia lớp thành nhóm nhỏ hơn ở những buổi sau để bé nào cũng nghe rõ hướng dẫn.';
      await prisma.workshopReview.create({
        data: {
          id: rid(`wreview:${n}`),
          workshopId: workshop.id,
          userId: user.id,
          registrationId: registration.id,
          rating,
          tags,
          content,
          reply,
          repliedAt: reply ? past(plus(at, 4 * HOUR), 1) : null,
          repliedById: reply ? admin?.id ?? null : null,
          createdAt: at,
          updatedAt: at,
        },
      });
    }
  }

  const revenue = orders.reduce((n, o) => n + o.total, 0);
  const vip = {
    orders: vipOrders.length,
    month: VIP.filter(([, , plan]) => plan === 'month').length,
    year: VIP.filter(([, , plan]) => plan === 'year').length,
    revenue: vipOrders.reduce((n, o) => n + o.total, 0),
    active: vipActive,
    plans: `${plans.month.name} ${plans.month.price.toLocaleString('vi-VN')}đ, ${plans.year.name} ${plans.year.price.toLocaleString('vi-VN')}đ`,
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
  console.log(`  Workshop "${WORKSHOP.title}" 14/11 15:00–17:00: ${made.seats} bé đăng ký, ${made.came} bé có mặt · trực: ${made.staff.join(', ') || 'chưa có nhân viên'}`);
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
