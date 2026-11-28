"""Post-decode speech validation, independent of microphone and GPU."""
import re
import unicodedata

# Reject only standalone, observed boilerplate, not discussions about a channel.
_BOILERPLATE = re.compile(
    r'(?:(?:các\s+bạn\s+)?hãy\s+)?(?:subscribe|đăng\s+k[íý])\s+cho\s+kênh\s+(?:la\s*la\s*school|ghiền\s+mì\s+gõ)\s+để\s+không\s+bỏ\s+lỡ\s+những\s+video\s+hấp\s+dẫn', re.I)


def validate_segments(segments):
    """Return accepted text and rejection reason. Keep short commands intact."""
    segments = list(segments)
    text = ' '.join(s.text.strip() for s in segments if s.text.strip()).strip()
    if not text:
        return '', 'no_speech'
    normalized = unicodedata.normalize('NFC', text).casefold()
    normalized = re.sub(r'[^\w\s]', ' ', normalized)
    normalized = ' '.join(normalized.split())
    if _BOILERPLATE.fullmatch(normalized):
        return '', 'known_boilerplate'
    # Combined thresholds: a low log probability alone does not reject speech.
    if all(getattr(s, 'no_speech_prob', 0.0) >= 0.6 and
           getattr(s, 'avg_logprob', 0.0) <= -0.8 for s in segments):
        return '', 'low_confidence_no_speech'
    return text, ''
