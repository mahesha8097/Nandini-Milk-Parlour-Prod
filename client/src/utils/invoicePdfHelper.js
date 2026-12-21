import html2canvas from 'html2canvas';
import { jsPDF } from 'jspdf';

/**
 * Sanitizes an invoice filename segment cleanly for direct OS downloads.
 */
export function sanitizeInvoiceFilename(name) {
  return String(name || 'Invoice')
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .replace(/_{2,}/g, '_') || 'Invoice';
}

/**
 * Saves an HTMLCanvasElement as a crisp A4 PDF directly in 1 click (supports single & multi-page).
 */
export function saveCanvasAsPdf(canvas, fileName = 'Invoice.pdf') {
  if (!canvas) {
    throw new Error('Unable to capture invoice canvas.');
  }
  const safeName = `${sanitizeInvoiceFilename(String(fileName).replace(/\.pdf$/i, ''))}.pdf`;

  const pdf = new jsPDF({ orientation: 'p', unit: 'mm', format: 'a4', compress: true });
  const margin = 8;
  const contentWidth = 210 - margin * 2; // 194mm
  const pageContentHeight = 297 - margin * 2; // 281mm
  const totalImgHeight = (canvas.height * contentWidth) / canvas.width;

  if (totalImgHeight <= pageContentHeight) {
    const imgData = canvas.toDataURL('image/png');
    pdf.addImage(imgData, 'PNG', margin, margin, contentWidth, totalImgHeight, undefined, 'FAST');
  } else {
    const pxPerMm = canvas.width / contentWidth;
    const sliceHeightPx = Math.floor(pageContentHeight * pxPerMm);
    let offsetY = 0;
    let pageIdx = 0;

    while (offsetY < canvas.height) {
      const chunkH = Math.min(sliceHeightPx, canvas.height - offsetY);
      const pageCanvas = document.createElement('canvas');
      pageCanvas.width = canvas.width;
      pageCanvas.height = chunkH;
      const ctx = pageCanvas.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, pageCanvas.width, pageCanvas.height);
      ctx.drawImage(canvas, 0, offsetY, canvas.width, chunkH, 0, 0, canvas.width, chunkH);
      const pageImg = pageCanvas.toDataURL('image/jpeg', 0.96);
      const renderH = chunkH / pxPerMm;

      if (pageIdx > 0) pdf.addPage();
      pdf.addImage(pageImg, 'JPEG', margin, margin, contentWidth, renderH, undefined, 'FAST');
      offsetY += chunkH;
      pageIdx += 1;
    }
  }

  pdf.save(safeName);
  return safeName;
}

/**
 * Captures a DOM element with html2canvas and immediately triggers a direct .pdf download.
 */
export async function downloadElementAsPdf({ element, fileName = 'Invoice.pdf', width = 760, windowWidth = 1200, scale = 1.8 }) {
  if (!element) {
    throw new Error('Invoice element not found.');
  }

  const canvas = await html2canvas(element, {
    scale,
    width,
    windowWidth,
    scrollX: 0,
    scrollY: 0,
    useCORS: true,
    allowTaint: true,
    backgroundColor: '#ffffff',
    logging: false,
    ignoreElements: (el) => {
      if (!el || !el.tagName) return false;
      const tag = el.tagName.toUpperCase();
      if (tag === 'HTML' || tag === 'HEAD' || tag === 'BODY' || tag === 'STYLE' || tag === 'LINK') return false;
      return !(el === element || element.contains(el) || el.contains(element));
    },
    onclone: (clonedDoc) => {
      const clonedEl = element.id ? clonedDoc.getElementById(element.id) : null;
      if (clonedEl) {
        clonedEl.style.width = `${width}px`;
        clonedEl.style.minWidth = `${width}px`;
        clonedEl.style.maxWidth = `${width}px`;
        clonedEl.style.boxSizing = 'border-box';
        clonedEl.style.margin = '0 auto';
        clonedEl.style.transform = 'none';
      }
      const offscreenSection = clonedDoc.querySelector('.offscreen-invoice-section');
      if (offscreenSection) {
        offscreenSection.style.left = '0px';
        offscreenSection.style.position = 'static';
        offscreenSection.style.width = `${width}px`;
        offscreenSection.style.minWidth = `${width}px`;
      }
      clonedDoc.querySelectorAll('.invoice-datewise-scroll, .invoice-scroll-container').forEach((sc) => {
        sc.scrollLeft = 0;
        sc.style.overflow = 'visible';
      });
    }
  });

  return saveCanvasAsPdf(canvas, fileName);
}
