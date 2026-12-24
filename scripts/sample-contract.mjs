// A made-up two-party agreement with the parts real Word contracts use: styles, legal
// numbering, tables, signature lines and a page-number footer. Used by tests and the pilot.
import { crc32, deflateRawSync } from 'node:zlib'

const main = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
const office = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const type = 'application/vnd.openxmlformats-officedocument.wordprocessingml.'
const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\r\n'

export function zip(parts) {
  const local = []
  const central = []
  let offset = 0
  for (const [name, content] of Object.entries(parts)) {
    const data = Buffer.from(content)
    const packed = deflateRawSync(data)
    const path = Buffer.from(name)
    const fields = Buffer.alloc(26)
    fields.writeUInt16LE(20, 0)
    fields.writeUInt16LE(8, 4)
    fields.writeUInt32LE(crc32(data), 10)
    fields.writeUInt32LE(packed.length, 14)
    fields.writeUInt32LE(data.length, 18)
    fields.writeUInt16LE(path.length, 22)
    local.push(Buffer.from('PK\x03\x04', 'latin1'), fields, path, packed)
    const rest = Buffer.alloc(14)
    rest.writeUInt32LE(offset, 10)
    central.push(Buffer.from('PK\x01\x02\x14\x00', 'latin1'), fields, rest, path)
    offset += 30 + path.length + packed.length
  }
  const directory = Buffer.concat(central)
  const end = Buffer.alloc(22)
  end.write('PK\x05\x06', 'latin1')
  end.writeUInt16LE(Object.keys(parts).length, 8)
  end.writeUInt16LE(Object.keys(parts).length, 10)
  end.writeUInt32LE(directory.length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...local, directory, end])
}

const run = (text, props = '') =>
  `<w:r>${props && `<w:rPr>${props}</w:rPr>`}<w:t xml:space="preserve">${text}</w:t></w:r>`
const paragraph = (content, props = '') => `<w:p><w:pPr>${props}</w:pPr>${content}</w:p>`
const listed = (level, content) =>
  paragraph(
    content,
    `<w:pStyle w:val="Clause"/><w:numPr><w:ilvl w:val="${level}"/><w:numId w:val="1"/></w:numPr>`,
  )
const field = (code) =>
  `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> ${code} </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>9</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>`
const cell = (content) => `<w:tc><w:tcPr><w:tcW w:w="4680" w:type="dxa"/></w:tcPr>${content}</w:tc>`
const table = (rows, borders) =>
  `<w:tbl><w:tblPr>${borders ? `<w:tblBorders>${['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map((s) => `<w:${s} w:val="single" w:sz="4" w:color="auto"/>`).join('')}</w:tblBorders>` : ''}</w:tblPr><w:tblGrid><w:gridCol w:w="4680"/><w:gridCol w:w="4680"/></w:tblGrid>${rows.map((r) => `<w:tr>${r.map(cell).join('')}</w:tr>`).join('')}</w:tbl>`
const signatureBlock = (company) =>
  paragraph(run(company, '<w:b/>')) +
  ['By', 'Name', 'Title', 'Date']
    .map((label) =>
      paragraph(
        run(label + ':') + '<w:r><w:tab/></w:r><w:r><w:tab/></w:r>',
        '<w:tabs><w:tab w:val="left" w:pos="900"/><w:tab w:val="left" w:pos="4200" w:leader="underscore"/></w:tabs><w:spacing w:before="280"/>',
      ),
    )
    .join('')
const promise =
  'The Members shall act in good faith and in the best interests of the Company, shall keep complete and accurate books and records, and shall not incur any obligation on behalf of the Company in excess of $5,000 without the prior written consent of the other Member. '

export function sampleContract({ body = '', extra = {} } = {}) {
  const articles = [
    'Formation',
    'Membership interests',
    'Management',
    'Distributions',
    'Transfers',
    'General',
  ]
  const content =
    paragraph(run('Operating Agreement of Tidepool Ventures LLC'), '<w:pStyle w:val="Title"/>') +
    paragraph(
      run('This Operating Agreement (the “') +
        run('Agreement', '<w:b/>') +
        run(
          '”) divides the membership interests 80/20 between Harborlight Events Co. and Juniper Mills. Every name here is made up.',
        ),
    ) +
    body +
    articles
      .map(
        (name, i) =>
          listed(0, run(name, '<w:b/><w:caps/>')) +
          listed(1, run('Duties', '<w:u w:val="single"/>') + run('. ' + promise.repeat(1 + (i % 3)))) +
          listed(1, run('Notices. ' + promise)) +
          listed(2, run('in proportion to each Member’s Percentage Interest; and')) +
          listed(2, run('subject to § 4.1, as required by law.')),
      )
      .join('') +
    table(
      [
        [paragraph(run('Member', '<w:b/>')), paragraph(run('Percentage Interest', '<w:b/>'))],
        [paragraph(run('Harborlight Events Co.')), paragraph(run('80%'))],
        [paragraph(run('Juniper Mills')), paragraph(run('20%'))],
      ],
      true,
    ) +
    paragraph(
      run('The Members have signed this Agreement on the dates below.'),
      '<w:keepNext/><w:spacing w:before="360"/>',
    ) +
    table([[signatureBlock('Harborlight Events Co.'), signatureBlock('Juniper Mills')]])
  const level = (n, format, text, left, hanging) =>
    `<w:lvl w:ilvl="${n}"><w:start w:val="1"/><w:numFmt w:val="${format}"/>${n === 1 ? '<w:isLgl/>' : ''}<w:lvlText w:val="${text}"/><w:pPr><w:ind w:left="${left}" w:hanging="${hanging}"/></w:pPr></w:lvl>`
  return zip({
    '[Content_Types].xml': `${head}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="${type}document.main+xml"/><Override PartName="/word/styles.xml" ContentType="${type}styles+xml"/><Override PartName="/word/numbering.xml" ContentType="${type}numbering+xml"/><Override PartName="/word/footer1.xml" ContentType="${type}footer+xml"/></Types>`,
    '_rels/.rels': `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${office}/officeDocument" Target="word/document.xml"/></Relationships>`,
    'word/_rels/document.xml.rels': `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${office}/styles" Target="styles.xml"/><Relationship Id="rId2" Type="${office}/numbering" Target="numbering.xml"/><Relationship Id="rId3" Type="${office}/footer" Target="footer1.xml"/></Relationships>`,
    'word/document.xml': `${head}<w:document xmlns:w="${main}" xmlns:r="${office}"><w:body>${content}<w:sectPr><w:footerReference w:type="default" r:id="rId3"/><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720"/></w:sectPr></w:body></w:document>`,
    'word/styles.xml': `${head}<w:styles xmlns:w="${main}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Times New Roman"/><w:sz w:val="23"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="160" w:line="259" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"/><w:style w:type="paragraph" w:styleId="Title"><w:basedOn w:val="Normal"/><w:pPr><w:jc w:val="center"/></w:pPr><w:rPr><w:b/><w:sz w:val="32"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Clause"><w:basedOn w:val="Normal"/><w:pPr><w:jc w:val="both"/></w:pPr></w:style></w:styles>`,
    'word/numbering.xml': `${head}<w:numbering xmlns:w="${main}"><w:abstractNum w:abstractNumId="0">${level(0, 'upperRoman', 'Article %1.', 1200, 1200)}${level(1, 'decimal', '%1.%2', 720, 720)}${level(2, 'lowerLetter', '(%3)', 1440, 720)}</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>`,
    'word/footer1.xml': `${head}<w:ftr xmlns:w="${main}">${paragraph(run('Page ') + field('PAGE') + run(' of ') + field('NUMPAGES'), '<w:jc w:val="center"/>')}</w:ftr>`,
    ...extra,
  })
}
