#!/usr/bin/env python3
"""Gera index.html a partir de src/app.html (o mesmo app do Claude) + a ponte do Supabase.
Rodar: python3 build.py"""
import re, pathlib
R = pathlib.Path(__file__).parent
app = (R / 'src/app.html').read_text()
ponte = (R / 'src/supabase-ponte.js').read_text()
i = app.index('<div class="wrap">')
head, body = app[:i], app[i:]
head = head.replace('<meta name="claude:viewport-fit-sides" content="cover">\n', '')

def troca(txt, old, new):
    assert txt.count(old) == 1, old[:70]
    return txt.replace(old, new)

# conexão: em vez do banco do Claude, abre pelo Supabase (login + Face ID)
body = troca(body, """  db = (window.claude && typeof window.claude.use === 'function') ? await window.claude.use('db').catch(() => null) : null;
  if (!db) { $('#loading').textContent = 'Não foi possível abrir seus dados nesta visualização. Abra o Orçamento da Casa pelo link do Claude, com a sua conta.'; $('#anchor').textContent = ''; return; }
""", """  db = await window.ocAbrir().catch(e => { console.error(e); return null; });
  if (!db) { $('#loading').textContent = 'Não foi possível abrir seus dados.'; $('#anchor').textContent = ''; return; }
""")
# leitura de fotos pelo Claude: não existe fora do Claude (fica desligada)
body = re.sub(r"  window\.claude\.use\('sample'\)\.then\(.*?\n", "  sample = false; if (ready) render();\n", body, count=1)

gate = (R / 'src/gate.html').read_text()
html = f"""<!doctype html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="theme-color" content="#1F4FB8">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-title" content="Orçamento">
<meta name="apple-mobile-web-app-status-bar-style" content="default">
<link rel="manifest" href="manifest.json">
<link rel="apple-touch-icon" href="icons/apple-touch-icon.png">
<link rel="icon" href="icons/icon-192.png">
{head.strip()}
</head>
<body>
{gate}
<script src="https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.118.0/dist/umd/supabase.js"></script>
<script>
{ponte}
</script>
{body.rstrip()}
<p class="hint" style="text-align:center;margin:28px 0 8px"><button type="button" class="btn small" id="ocFid"></button> <button type="button" class="btn small" id="ocSair">Sair</button></p>
<script>
document.getElementById('ocSair').onclick = () => window.ocSair();
const fidTxt = () => document.getElementById('ocFid').textContent = window.ocFaceId.ligado() ? 'Face ID: ligado (desligar)' : 'Face ID: desligado';
document.getElementById('ocFid').onclick = () => {{ if (window.ocFaceId.ligado()) {{ window.ocFaceId.desligar(); fidTxt(); }} else {{ try {{ localStorage.removeItem('oc-fid-nao'); }} catch(e) {{}} location.reload(); }} }};
fidTxt();
</script>
<script>if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {{}});</script>
</body>
</html>
"""
(R / 'index.html').write_text(html)
print('index.html', len(html))
