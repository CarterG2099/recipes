/**
 * Shrinking a cookbook that's over the 50 MB storage limit: its JPEG photos are
 * scaled down and saved again, and everything else is left as it is. These run
 * in the browser because shrinking draws on a canvas. The PDFs and photos are
 * made there too: photos of random pixels, which hardly compress, so a few of
 * them make a book of any size.
 */
import { test, expect } from '@playwright/test';
import { setUp, ORIGIN } from './fakes.mjs';

const MB = 1024 * 1024;

/** In the page: helpers for making photos and PDFs. */
async function tools(page) {
  await page.evaluate(() => {
    window.noisePhoto = async (w, h, type = 'image/jpeg', quality = 0.95) => {
      const canvas = document.createElement('canvas');
      canvas.width = w; canvas.height = h;
      const ctx = canvas.getContext('2d');
      const img = ctx.createImageData(w, h);
      const chunk = new Uint8Array(65536);
      for (let at = 0; at < img.data.length; at += chunk.length) {
        crypto.getRandomValues(chunk);
        img.data.set(chunk.subarray(0, Math.min(chunk.length, img.data.length - at)), at);
      }
      for (let i = 3; i < img.data.length; i += 4) img.data[i] = 255;
      ctx.putImageData(img, 0, 0);
      const blob = await new Promise((res) => canvas.toBlob(res, type, quality));
      return new Uint8Array(await blob.arrayBuffer());
    };
    window.randomBytes = (n) => {
      const out = new Uint8Array(n);
      for (let at = 0; at < n; at += 65536) crypto.getRandomValues(out.subarray(at, Math.min(n, at + 65536)));
      return out;
    };
    /** Put a PDF in the book picker as if it had been chosen. */
    window.pickBook = (bytes, name) => {
      const input = document.querySelector('input[x-ref="bookPick"]');
      const dt = new DataTransfer();
      dt.items.add(new File([bytes], name, { type: 'application/pdf' }));
      input.files = dt.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
    };
  });
}

test('cookbook shrink: big JPEG photos are scaled down; small ones, other kinds and the text are left alone', async ({ page }) => {
  await setUp(page);
  await page.goto(`${ORIGIN}/cookbooks.html`);
  await tools(page);
  const result = await page.evaluate(async () => {
    const lib = await import('/js/vendor/pdf-lib.esm.min.js');
    const { shrinkPdf } = await import('/js/cookbooks.js');
    const { PDFDocument, PDFName, PDFRawStream } = lib;
    const doc = await PDFDocument.create();
    const page = doc.addPage([600, 800]);
    page.drawText('Turkey Chili');
    const big = await doc.embedJpg(await noisePhoto(3000, 2000));
    const small = await doc.embedJpg(await noisePhoto(120, 90, 'image/jpeg', 0.5));
    const png = await doc.embedPng(await noisePhoto(1800, 1800, 'image/png'));
    for (const [img, y] of [[big, 0], [small, 300], [png, 400]]) page.drawImage(img, { x: 0, y, width: 300, height: 200 });
    // A JPEG with a soft mask, and one no browser can open.
    const masked = await doc.embedJpg(await noisePhoto(2400, 2400));
    page.drawImage(masked, { x: 300, y: 0, width: 300, height: 300 });
    await doc.save();   // embedded images are only written into the document on save
    doc.context.lookup(masked.ref).dict.set(PDFName.of('SMask'), png.ref);
    const broken = doc.context.register(doc.context.stream(window.randomBytes(200 * 1024), {
      Type: 'XObject', Subtype: 'Image', Width: 2000, Height: 2000, ColorSpace: 'DeviceRGB', BitsPerComponent: 8, Filter: 'DCTDecode',
    }));

    const info = (ref) => {
      const s = doc.context.lookup(ref);
      const d = s.dict;
      return {
        w: d.get(PDFName.of('Width')).asNumber(), h: d.get(PDFName.of('Height')).asNumber(),
        cs: String(d.get(PDFName.of('ColorSpace'))), size: s.contents.length,
        smask: d.get(PDFName.of('SMask')) ? String(d.get(PDFName.of('SMask'))) : null,
      };
    };
    const before = { big: info(big.ref), small: info(small.ref), png: info(png.ref), masked: info(masked.ref), broken: info(broken) };
    const progress = [];
    const shrunk = await shrinkPdf(doc, { onProgress: (n, total) => progress.push([n, total]) });
    const after = { big: info(big.ref), small: info(small.ref), png: info(png.ref), masked: info(masked.ref), broken: info(broken) };

    // It still opens, with its page, and the big photo stays shrunk.
    const reopened = await PDFDocument.load(await doc.save());
    const kept = reopened.context.lookup(big.ref);
    return {
      shrunk, progress, before, after, pngRef: String(png.ref),
      pages: reopened.getPageCount(), keptWidth: kept.dict.get(PDFName.of('Width')).asNumber(), keptIsRaw: kept instanceof PDFRawStream,
    };
  });

  expect(result.shrunk).toBe(2);
  expect(result.progress).toEqual([[1, 3], [2, 3], [3, 3]], 'the big photo, the masked one and the broken one were tried');
  expect(result.after.big).toMatchObject({ w: 1600, h: 1067, cs: '/DeviceRGB' });
  expect(result.after.big.size).toBeLessThan(result.before.big.size / 3);
  expect(result.after.masked).toMatchObject({ w: 1600, h: 1600, smask: result.pngRef });
  expect(result.after.small).toEqual(result.before.small);
  expect(result.after.png).toEqual(result.before.png);
  expect(result.after.broken).toEqual(result.before.broken);
  expect(result.pages).toBe(1);
  expect(result.keptWidth).toBe(1600);
  expect(result.keptIsRaw).toBe(true);
});

test('cookbook shrink: a book over 50 MB is shrunk, uploaded, and looked through', async ({ page }) => {
  test.setTimeout(120_000);
  const calls = await setUp(page);
  await page.goto(`${ORIGIN}/cookbooks.html`);
  await tools(page);
  const size = await page.evaluate(async () => {
    const { PDFDocument } = await import('/js/vendor/pdf-lib.esm.min.js');
    const doc = await PDFDocument.create();
    const photo = await noisePhoto(3000, 4000);
    let n = 0;
    while (n * photo.length < 52 * 1024 * 1024) {
      const p = doc.addPage([600, 800]);
      p.drawText(`Recipe ${n + 1}`);
      p.drawImage(await doc.embedJpg(photo), { x: 0, y: 0, width: 600, height: 800 });
      n += 1;
    }
    window.bigBook = await doc.save();
    return window.bigBook.length;
  });
  expect(size).toBeGreaterThan(50 * MB);
  await page.evaluate(() => pickBook(window.bigBook, 'Big_Book.pdf'));

  await expect(page.locator('.found-banner > div')).toHaveText(/^Shrunk from \d+(\.\d)? MB to \d+(\.\d)? MB to fit\.$/, { timeout: 90_000 });
  await expect(page.getByRole('heading', { name: '📖 Big Book' })).toBeVisible();
  expect(calls.bookUploads[0].size).toBeLessThan(50 * MB);
  // The shrunk copy is the one queued, and every page is still there.
  await expect(page.locator('.book-progress > span:visible')).toContainText('in the background', { timeout: 60_000 });
  const { id, page_count: pageCount } = calls.cookbookWrites[0].insert;
  expect(calls.chunkInserts.at(-1).to_page).toBe(pageCount);
  const pageFiles = calls.bookUploads.filter((u) => u.name.startsWith(`${id}/p/`));
  const pages = pageFiles.map((u) => Number(u.name.match(/(\d+)\.pdf$/)[1]));
  expect([...new Set(pages)]).toEqual(Array.from({ length: pageCount }, (_, i) => i + 1));
  expect(pageFiles.every((u) => u.size < 50 * MB)).toBe(true);
  // Each page's photo, from the shrunk copy, is kept small to show beside its recipes.
  await expect.poll(() => calls.cookbookWrites.at(-1)?.photo_pages?.length, { timeout: 30_000 }).toBe(pageCount);
  const photos = calls.bookUploads.filter((u) => u.name.startsWith(`${id}/t/`));
  expect(photos).toHaveLength(pageCount);
  for (const p of photos) expect(p.size, p.name).toBeLessThan(200 * 1024);
  expect(calls.bookDownloads).toEqual([]);
});

test('cookbook shrink: a book still over 50 MB after shrinking says how big it got and is not uploaded', async ({ page }) => {
  test.setTimeout(120_000);
  const calls = await setUp(page);
  await page.goto(`${ORIGIN}/cookbooks.html`);
  await tools(page);
  await page.evaluate(async () => {
    const { PDFDocument } = await import('/js/vendor/pdf-lib.esm.min.js');
    const doc = await PDFDocument.create();
    doc.addPage().drawText('Mostly an attachment');
    await doc.attach(window.randomBytes(51 * 1024 * 1024), 'extras.bin', { mimeType: 'application/octet-stream' });
    pickBook(await doc.save(), 'Huge.pdf');
  });
  await expect(page.getByRole('alert')).toHaveText(/^Even with its photos shrunk, that book is 51(\.\d)? MB, over the 50 MB that can be stored\.$/, { timeout: 90_000 });
  expect(calls.bookUploads).toEqual([]);
  expect(calls.cookbookWrites).toEqual([]);
});
