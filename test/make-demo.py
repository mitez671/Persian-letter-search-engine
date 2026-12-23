"""Write a tiny synthetic circular as a DOCX for the phone smoke test."""
import sys
from html import escape
from zipfile import ZIP_DEFLATED, ZipFile


def paragraph(text):
    return f'<w:p><w:r><w:t>{escape(text)}</w:t></w:r></w:p>'


def row(*cells):
    return '<w:tr>' + ''.join(f'<w:tc>{paragraph(cell)}</w:tc>' for cell in cells) + '</w:tr>'


body = (
    paragraph('نمونهٔ ساختگی برای آزمایش نرم‌افزار. این متن بخشنامهٔ بانکی واقعی نیست.')
    + paragraph('ماده ۳۵. حداکثر مهلت تمدید ضمانت‌نامه آبی ۱۹ روز است.')
    + paragraph('تبصره ۲. در صورت نقص امضای متقاضی، تمدید متوقف می‌شود.')
    + '<w:tbl>' + row('مدت تمدید', 'نوع') + row('۷ روز', 'ضمانت‌نامه سبز') + '</w:tbl>'
    + paragraph('ماده ۳۶. بایگانی فرم فروش اقساطی در پوشهٔ مستقل انجام می‌شود.')
)
with ZipFile(sys.argv[1], 'w', compression=ZIP_DEFLATED) as docx:
    docx.writestr('[Content_Types].xml', '''<?xml version="1.0"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>''')
    docx.writestr('_rels/.rels', '''<?xml version="1.0"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>''')
    docx.writestr('word/document.xml',
                  '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
                  f'<w:body>{body}</w:body></w:document>')
