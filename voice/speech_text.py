# -*- coding: utf-8 -*-
"""Chuẩn hoá văn bản trước khi đọc thành tiếng.

Mục tiêu: không làm mất nội dung, không đọc metadata bộ nhớ, và đọc đúng địa chỉ IP,
URL, số phiên bản, số thập phân, số nghìn và các ký hiệu thường gặp.
Mô-đun thuần Python, không phụ thuộc phần cứng để kiểm thử được trên mọi máy.
"""
import re
import unicodedata
from urllib.parse import urlsplit

_DIGITS = ['không', 'một', 'hai', 'ba', 'bốn', 'năm', 'sáu', 'bảy', 'tám', 'chín']

_META_START_RE = re.compile(r'^\s*(Nguồn bộ nhớ|Thông tin liên quan được lưu tại)', re.I)
_META_BLOCK_RE = re.compile(r'(?:^|\n)\s*(?:Nguồn bộ nhớ|Thông tin liên quan được lưu tại)\s*:?', re.I)
_META_INLINE_RES = [
    re.compile(r'\[\s*memory/[^\]\n]*\]', re.I),
    re.compile(r'\(\s*memory/[^)\n]*\)', re.I),
    re.compile(r'\bmemory/[\w\-.]+\.md\b(?:\s*\(\s*dòng\s*\d+\s*\))?', re.I),
    re.compile(r'\(\s*dòng\s*\d+\s*\)', re.I),
]
_URL_RE = re.compile(r'https?://[^\s,;<>"\')\]]+', re.I)
_IP_RE = re.compile(r'(?<![\w.])(\d{1,3}(?:\.\d{1,3}){3})(?!\w)(?!\.\d)(?::(\d{1,5}))?')
_THOUSANDS_RE = re.compile(r'(?<![\d.])\d{1,3}(?:\.\d{3})+(?![\d.])')
_VERSION_RE = re.compile(r'(?<![\w.])[vV]?\d+(?:\.\d+){2,}(?![\w.])')
_LINK_RE = re.compile(r'\[([^\]\n]+)\]\([^)\n]*\)')
_BOUNDARY_RE = re.compile(r'(?<=[.!?…])\s+|\n+')


def _spell_digits(digits):
    return ' '.join(_DIGITS[int(c)] for c in digits if c.isdigit())


def _host_words(host):
    if host.lower() == 'localhost':
        return 'localhost'
    if re.fullmatch(r'\d{1,3}(?:\.\d{1,3}){3}', host):
        return ' chấm '.join(_spell_digits(p) for p in host.split('.'))
    return host.replace('.', ' chấm ')


def _ip_repl(m):
    words = _host_words(m.group(1))
    if m.group(2):
        words += ' cổng ' + _spell_digits(m.group(2))
    return words


def _url_words(url):
    try:
        parts = urlsplit(url)
        host = parts.hostname or ''
        port = parts.port
    except ValueError:
        return url
    words = []
    if host:
        words.append('địa chỉ ' + _host_words(host))
    if port:
        words.append('cổng ' + _spell_digits(str(port)))
    path = parts.path.strip('/')
    if path:
        segs = [seg.replace('_', ' ').replace('.', ' chấm ') for seg in path.split('/')]
        words.append('đường dẫn ' + ' gạch chéo '.join(segs))
    return ' '.join(words)


def _version_repl(m):
    raw = m.group(0)
    prefix = 'phiên bản ' if raw[0] in 'vV' else ''
    body = raw[1:] if raw[0] in 'vV' else raw
    return prefix + ' chấm '.join(body.split('.'))


def _keep_char(c):
    if c.isspace():
        return True
    return unicodedata.category(c)[0] in 'LMNP'


def cut_metadata(text):
    """Cắt phần nguồn bộ nhớ ở cuối câu trả lời. Trả về (văn bản còn lại, có cắt hay không)."""
    m = _META_BLOCK_RE.search(text)
    if m:
        return text[:m.start()], True
    return text, False


def clean_for_speech(text):
    """Văn bản đã chuẩn hoá để đưa vào TTS. Không cắt bớt nội dung ngoài metadata nguồn."""
    text = unicodedata.normalize('NFC', str(text or ''))
    text, _ = cut_metadata(text)
    for rx in _META_INLINE_RES:
        text = rx.sub(' ', text)
    text = _LINK_RE.sub(r'\1', text)
    # Markdown
    text = re.sub(r'\*\*(.+?)\*\*', r'\1', text)
    text = re.sub(r'__(.+?)__', r'\1', text)
    text = re.sub(r'\*(.+?)\*', r'\1', text)
    text = re.sub(r'`+', '', text)
    text = re.sub(r'(?m)^\s{0,3}#{1,6}\s*', '', text)
    text = re.sub(r'(?m)^\s*[-*•]\s+', '', text)
    text = re.sub(r'(?m)^\s*\d+[.)]\s+', '', text)
    # Địa chỉ và số: URL trước, rồi IP (kèm cổng), rồi số phiên bản
    text = _URL_RE.sub(lambda m: ' ' + _url_words(m.group(0)) + ' ', text)
    text = _IP_RE.sub(_ip_repl, text)
    text = _THOUSANDS_RE.sub(lambda m: m.group(0).replace('.', ''), text)
    text = _VERSION_RE.sub(_version_repl, text)
    text = re.sub(r'(?<=\d)\.(?=\d)', ' phẩy ', text)
    # Ký hiệu
    text = re.sub(r'\s*%', ' phần trăm', text)
    text = re.sub(r'°\s*C\b', ' độ C', text)
    text = text.replace('°', ' độ ')
    text = re.sub(r'\s\+\s', ' cộng ', text)
    text = re.sub(r'\s=\s', ' bằng ', text)
    text = text.replace('×', ' nhân ')
    text = text.replace('_', ' ').replace('/', ' ')
    # Ký hiệu đánh dấu không bao giờ nên được đọc thành tiếng
    text = re.sub(r'[*#|~^<>{}\[\]\\]', ' ', text)
    text = ''.join(c if _keep_char(c) else ' ' for c in text)
    text = re.sub(r'\s+', ' ', text).strip()
    text = re.sub(r'\s+([,.;:!?])', r'\1', text)
    return text


def split_long(text, max_chars):
    """Tách đoạn dài theo dấu phẩy/chấm phẩy hoặc khoảng trắng. Không bỏ ký tự nào, không cắt giữa từ."""
    out = []
    rest = text.strip()
    while len(rest) > max_chars:
        window = rest[:max_chars + 1]
        floor = max_chars // 3
        punct = max(window.rfind(', '), window.rfind('; '))
        space = window.rfind(' ')
        if punct >= floor:
            cut = punct + 1          # giữ dấu phẩy ở đoạn trước
        elif space >= floor:
            cut = space
        else:
            cut = max_chars          # không có khoảng trắng: buộc phải cắt (hiếm)
        out.append(rest[:cut].strip())
        rest = rest[cut:].strip()
    if rest:
        out.append(rest)
    return [p for p in out if p]


class SpeechSegmenter:
    """Nhận token theo luồng, trả về các câu hoàn chỉnh đã chuẩn hoá để đọc.

    - Câu chỉ được phát khi đã gặp ranh giới (dấu kết câu + khoảng trắng, hoặc xuống dòng).
    - Dấu chấm trong IP, URL, số thập phân không có khoảng trắng nên không bị tách.
    - Khi gặp khối nguồn bộ nhớ, dừng hẳn và không đọc phần đó.
    """

    def __init__(self, max_chars=220):
        self.buf = ''
        self.max_chars = max_chars
        self.closed = False

    def feed(self, text):
        if self.closed:
            return []
        self.buf += text
        return self._drain(final=False)

    def flush(self):
        if self.closed:
            self.buf = ''
            return []
        out = self._drain(final=True)
        self.buf = ''
        return out

    def _emit(self, raw):
        raw = raw.strip()
        if not raw:
            return []
        if _META_START_RE.match(raw):
            self.closed = True
            return []
        raw, has_meta = cut_metadata(raw)
        if has_meta:
            self.closed = True
        cleaned = clean_for_speech(raw)
        if not cleaned:
            return []
        return split_long(cleaned, self.max_chars)

    def _drain(self, final):
        out = []
        while True:
            boundary = None
            for cand in _BOUNDARY_RE.finditer(self.buf):
                if cand.start() > 0 and self.buf[:cand.start()].strip():
                    boundary = cand
                    break
            if boundary is not None:
                sentence = self.buf[:boundary.start()]
                self.buf = self.buf[boundary.end():]
                out += self._emit(sentence)
                if self.closed:
                    self.buf = ''
                    break
                continue
            if not final and len(self.buf) > self.max_chars * 2:
                # câu quá dài không có dấu kết: cắt tại khoảng trắng gần nhất
                cut = self.buf.rfind(' ', self.max_chars // 2, self.max_chars * 2)
                if cut > 0:
                    out += self._emit(self.buf[:cut])
                    self.buf = self.buf[cut + 1:]
                    continue
            break
        if final and self.buf.strip():
            out += self._emit(self.buf)
            self.buf = ''
        return out
