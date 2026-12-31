"""Build a self-contained offline viewer without including machine data."""
from pathlib import Path

root = Path(__file__).resolve().parent
web = root / 'web'
page = (web / 'index.html').read_text(encoding='utf8')
style = (web / 'style.css').read_text(encoding='utf8')
script = (web / 'app.js').read_text(encoding='utf8')
page = page.replace('<link rel="stylesheet" href="style.css">', '<style>' + style + '</style>')
page = page.replace('<script src="app.js"></script>', '<script>' + script + '</script>')
page = page.replace("const live=location.protocol==='http:'&&location.hostname==='127.0.0.1'&&location.pathname==='/'", "const live=false")
out = root / 'dist' / 'emmc-dashboard.html'
out.parent.mkdir(exist_ok=True)
out.write_text(page, encoding='utf8')
print(out)
