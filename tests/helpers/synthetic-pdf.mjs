/** A generated PDF. No real manual or user data is used in security tests. */
export function syntheticPdf(pages = 1, { textByPage = [], monochromeScanPage } = {}) {
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', `<< /Type /Pages /Kids [${Array.from({ length: pages }, (_, i) => `${i + 3} 0 R`).join(' ')}] /Count ${pages} >>`,
    ...Array.from({ length: pages }, () => '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] >>')];
  if (textByPage.length) {
    const font = objects.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
    for (const [index, text] of textByPage.entries()) {
      if (index >= pages || !text) continue;
      const lines = text.split('\n').map(line => `(${line.replace(/[\\()]/gu, char => '\\' + char)}) Tj`);
      const stream = `BT /F1 12 Tf 14 TL 10 250 Td ${lines.join(' T* ')} ET\n`;
      const content = objects.push(`<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}endstream`);
      objects[index + 2] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 300] /Resources << /Font << /F1 ${font} 0 R >> >> /Contents ${content} 0 R >>`;
    }
  }
  if (monochromeScanPage >= 1 && monochromeScanPage <= pages) {
    // A generated black frame on a white field, encoded as a 128×64 Group 4 fax strip.
    const scan = Buffer.from('JqGQG///Iuwv////////+QYHv///////////////////x/////////j//wAQAQ==', 'base64').toString('hex') + '>';
    const image = objects.push(`<< /Type /XObject /Subtype /Image /Width 128 /Height 64 /ColorSpace /DeviceGray /BitsPerComponent 1 /Filter [/ASCIIHexDecode /CCITTFaxDecode] /DecodeParms [null << /K -1 /Columns 128 /Rows 64 /BlackIs1 false >>] /Length ${scan.length} >>\nstream\n${scan}\nendstream`);
    const drawing = 'q 595 0 0 842 0 0 cm /Scan Do Q\n';
    const content = objects.push(`<< /Length ${drawing.length} >>\nstream\n${drawing}endstream`);
    objects[monochromeScanPage + 1] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /XObject << /Scan ${image} 0 R >> >> /Contents ${content} 0 R >>`;
  }
  let pdf = '%PDF-1.4\n'; const offsets = [0];
  for (const [i, object] of objects.entries()) { offsets.push(Buffer.byteLength(pdf)); pdf += `${i + 1} 0 obj\n${object}\nendobj\n`; }
  const xref = Buffer.byteLength(pdf);
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.slice(1).map(offset => String(offset).padStart(10, '0') + ' 00000 n \n').join('')}`;
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf);
}
export const syntheticManual = () => ({ base64: syntheticPdf().toString('base64'), rightsConfirmed: true });
