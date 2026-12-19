// نواة استخراج البوكسات وتخطيط استيرادها: مشتركة بين سطر الأوامر ولوحة الإدارة.
// استخراج بيانات البوكس من صفحته (HTML) بلا ذكاء اصطناعي.
// يأخذ فقط: الاسم العربي، والسعر، والسعر القديم، والصور، ووصف المنتج وطريقة الاستخدام.
// لا يستنتج سعر البوكس من مجموع القطع: يعرض الفرق كتحذير فقط.

const decode = (s) => String(s || '')
  .replace(/<[^>]+>/g, ' ')
  .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;|&#x27;/g, "'")
  .replace(/\s+/g, ' ').trim();

const num = (s) => {
  const m = String(s || '').replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d))).match(/\d+(?:[.,]\d+)?/);
  return m ? Number(m[0].replace(',', '.')) : null;
};

const httpsOnly = (u) => (/^https:\/\//.test(u || '') ? u : null);

/** يعيد {box, items, warnings} */
export function extractBox(html) {
  const src = String(html || '');
  const warnings = [];

  // ---- الكرت الرئيسي للبوكس
  const heroBlock = (src.match(/<div class="hero-card"[\s\S]*?<div class="cta-group"/) || [''])[0];
  const h1 = decode((heroBlock.match(/<h1[^>]*>([\s\S]*?)<\/h1>/) || [])[1]);
  const now = num((heroBlock.match(/class="now"[^>]*>([\s\S]*?)<\/span>/) || [])[1]);
  const old = num((heroBlock.match(/class="old"[^>]*>([\s\S]*?)<\/span>/) || [])[1]);
  const boxImage = httpsOnly((src.match(/<img[^>]*class="boxImg"[^>]*src="([^"]+)"/) || src.match(/<img[^>]*id="heroBoxImg"[^>]*src="([^"]+)"/) || [])[1]);
  const box = { name: h1 || null, price: now, oldPrice: old, image: boxImage };
  if (!box.name) warnings.push('لم يُعثر على اسم البوكس (h1)');
  if (box.price == null) warnings.push('لم يُعثر على سعر البوكس');

  // ---- بطاقات المنتجات: كل بطاقة تبدأ بـ <div class="prod" id="...">
  const cards = src.split(/(?=<div class="prod"[^>]*id="[^"]*")/).slice(1);
  const items = [];
  for (const c of cards) {
    const cardEnd = c.search(/<div class="prod"|<div class="sec-head"|<\/section>/);
    const body = cardEnd > 0 ? c.slice(0, cardEnd) : c;
    const name = decode((body.match(/<p class="n"[^>]*>([\s\S]*?)<\/p>/) || [])[1]);
    const price = num((body.match(/<span class="p"[^>]*>([\s\S]*?)<\/span>/) || [])[1]);
    const image = httpsOnly((body.match(/<img[^>]*src="([^"]+)"/) || [])[1]);
    const description = decode((body.match(/<p class="d"[^>]*>([\s\S]*?)<\/p>/) || [])[1]);
    const usage = decode((body.match(/<details>[\s\S]*?<p>([\s\S]*?)<\/p>/) || [])[1]);
    const sourceId = (body.match(/<button[^>]*class="add"[^>]*data-id="([^"]+)"/) || [])[1] || null;
    if (!name) { warnings.push('بطاقة بلا اسم تم تجاوزها'); continue; }
    if (price == null) warnings.push(`«${name}»: بلا سعر`);
    if (!image) warnings.push(`«${name}»: بلا صورة https`);
    items.push({ sourceId, name, price, image, description: description || null, usage: usage || null });
  }

  if (!items.length) warnings.push('لم تُستخرج أي قطعة');
  // مقارنة فقط: لا نستبدل السعر المصدر بالمجموع
  if (box.oldPrice != null && items.length) {
    const sum = items.reduce((a, i) => a + (i.price || 0), 0);
    if (sum !== box.oldPrice) warnings.push(`مجموع القطع ${sum} لا يطابق السعر القديم للبوكس ${box.oldPrice} (لم يُغيَّر شيء)`);
  }
  return { box, items, warnings };
}

const SLUG = /^[a-z0-9][a-z0-9-]{1,39}$/;
const safeKey = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'item';

/**
 * يحوّل نتيجة الاستخراج إلى عمليات كتابة للمنتجات (بلا كتابة فعلية).
 * - المعرّفات ثابتة من slug ومعرّف المصدر: إعادة الاستيراد تحدّث ولا تكرّر.
 * - القطع الجديدة والبوكس تُنشأ «مخفية» حتى تراجعها الإدارة وتنشرها.
 * - القطع التي لا سعر لها تُستبعد بتحذير، ولا يُخمَّن سعر أبداً.
 * - المنتجات الموجودة مسبقاً لا تُمس حالتها (status) ولا كودها.
 */
export function planBoxImport(extracted, { slug, categoryId = '', categoryName = '', existingIds = new Set(), brandName = '' } = {}) {
  if (!SLUG.test(String(slug || ''))) throw new Error('المعرّف المختصر يجب أن يكون أحرفاً إنجليزية وأرقاماً وشرطة (مثل bicano-beauty)');
  const { box, items, warnings: inWarn = [] } = extracted;
  const warnings = [...inWarn];
  if (!box?.name) throw new Error('لم يُعثر على اسم البوكس');
  if (box.price == null || !(box.price > 0)) throw new Error('لم يُعثر على سعر البوكس، لا يُستنتج من القطع');

  const usedIds = new Set();
  const uniq = (id) => { let x = id, n = 2; while (usedIds.has(x)) x = `${id}-${n++}`; usedIds.add(x); return x; };
  const boxId = uniq(`${slug}-box`);
  const ops = [];
  const itemIds = [];

  items.forEach((it, i) => {
    if (it.price == null || !(it.price > 0)) { warnings.push(`«${it.name}» استُبعدت: بلا سعر`); return; }
    const id = uniq(`${slug}-${safeKey(it.sourceId || String(i + 1))}`);
    itemIds.push(id);
    ops.push({ id, isNew: !existingIds.has(id), data: {
      name: it.name, categoryId, categoryName, brandName,
      description: it.description || '', usage: it.usage || '',
      images: it.image ? [it.image] : [],
      sizes: [{ label: 'قطعة', price: it.price }], minPrice: it.price,
      flavors: [], boxId, source: 'box-import', sourceBox: slug, sourceId: it.sourceId || null,
    } });
  });

  if (!itemIds.length) throw new Error('لا توجد قطعة صالحة للاستيراد');

  ops.unshift({ id: boxId, isNew: !existingIds.has(boxId), data: {
    name: box.name, categoryId, categoryName, brandName,
    description: '', usage: '',
    images: box.image ? [box.image] : [],
    sizes: [{ label: 'بوكس كامل', price: box.price }], minPrice: box.price,
    oldPrice: box.oldPrice || 0, includes: itemIds, isBox: true,
    flavors: [], source: 'box-import', sourceBox: slug,
  } });

  // الحالة والكود لا يُكتبان إلا للمنتج الجديد، فلا تُعاد حالة منشورة إلى مخفية عند إعادة الاستيراد
  for (const op of ops) {
    if (op.isNew) { op.data.status = 'hidden'; op.data.code = `BOX-${op.id.toUpperCase()}`.slice(0, 60); }
  }
  return { ops, warnings, summary: { box: box.name, price: box.price, oldPrice: box.oldPrice ?? null, items: itemIds.length, newCount: ops.filter(o => o.isNew).length, updateCount: ops.filter(o => !o.isNew).length } };
}
