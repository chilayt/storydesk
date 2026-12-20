"""Read a bounded, in-memory selection. No extraction, embedded code or network."""
import io,sys,os,json,zipfile,re,xml.etree.ElementTree as ET
from html.parser import HTMLParser

class Page(HTMLParser):
    def __init__(self):
        super().__init__()
        self.out=[]
        self.hidden=0
    def handle_starttag(self,t,attrs):
        if t in ('script','style','template','noscript'):self.hidden+=1
    def handle_endtag(self,t):
        if t in ('script','style','template','noscript'):self.hidden=max(0,self.hidden-1)
    def handle_data(self,data):
        if not self.hidden and data.strip():self.out.append(data.strip())

def html(data):
    p=Page()
    p.feed(data.decode('utf-8-sig'))
    return '\n'.join(p.out)

def xml(data):
    if b'<!ENTITY' in data.upper() or b'\0' in data: raise ValueError()
    return ET.fromstring(data)

def paragraphs(data):
    return '\n'.join(''.join(t.text or '' for t in p.iter() if t.tag.endswith('}t'))
                     for p in xml(data).iter() if p.tag.endswith('}p'))

def extract(ext,data,member):
    if ext in ['txt','md','csv','vtt','srt']:return data.decode('utf-8-sig')
    if ext in ['html','htm','xhtml']:return html(data)
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        names=z.namelist()
        if len(names)>2500 or len(set(names))!=len(names) or sum(v.file_size for v in z.infolist())>48000000:raise ValueError()
        def read(n):
            if z.getinfo(n).file_size>8000000:raise ValueError()
            return z.read(n)
        if ext=='zip':
            safe=[n for n in names if not n.endswith('/') and not any(part.startswith(('.','_')) or not part for part in n.split('/')) and not re.search(r'[:\\\x00-\x1f]',n)]
            if not member:return '\n'.join(safe)
            if member not in safe:raise ValueError()
            fmt=member.rsplit('.',1)[-1].lower()
            if fmt not in ('txt','md','csv','htm','html','docx','xlsx','pptx','epub'):raise ValueError()
            return extract(fmt,read(member),'')
        if ext=='docx':return paragraphs(read('word/document.xml'))
        parts=[]
        if ext=='xlsx':
            shared=[]
            if 'xl/sharedStrings.xml' in names:
                shared=[''.join(t.itertext()) for t in xml(read('xl/sharedStrings.xml'))]
            for n in names:
                if not re.fullmatch(r'xl/worksheets/sheet\d+\.xml',n):continue
                parts.append('['+n+']')
                for cell in xml(read(n)).iter():
                    if not cell.tag.endswith('}c'):continue
                    value=''.join(t.text or '' for t in cell.iter() if t.tag.endswith(('}v','}t')))
                    if cell.get('t')=='s':value=shared[int(value)]
                    parts.append(cell.get('r','')+' '+value)
        elif ext=='pptx':
            for n in sorted((n for n in names if re.fullmatch(r'ppt/slides/slide\d+\.xml',n)),key=lambda n:int(re.search(r'\d+',n)[0])):
                parts.append('['+n+']\n'+paragraphs(read(n)))
        elif ext=='epub':
            for n in names:
                if n.lower().endswith(('.html','.htm','.xhtml')):parts.append('['+n+']\n'+html(read(n)))
        return '\n'.join(parts)

if __name__=='__main__':
    text=extract(sys.argv[1],sys.stdin.buffer.read(),sys.argv[2])
    if not text.strip() or len(text)>2000000:raise ValueError()
    pos=int(sys.argv[3])
    print(json.dumps(dict(text=text[pos:pos+9000],nextOffset=pos+9000 if len(text)>pos+9000 else None)))
