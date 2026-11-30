# MediaDrop — Downloader Multi-Plataforma com Rolo da Câmera

Aplicação web (PWA) auto-hospedada para baixar vídeos na **resolução original** (YouTube, Instagram, TikTok sem marca d'água, X/Twitter, Facebook, Reddit, Pinterest, Vimeo, Twitch e mais de 1.000 sites suportados pelo `yt-dlp`) ou extrair áudio em **MP3 (320 kbps)**, **M4A**, **WAV** ou **OPUS**, com pipeline inteligente de **FFmpeg** para garantir compatibilidade com o **Rolo da Câmera (iOS/Android)**.

---

## Como iniciar no Windows

1. Dê um duplo clique em `start.bat` **ou** execute no terminal:
   ```powershell
   cd C:\Users\bruno\.gemini\antigravity\scratch\media-downloader
   node server.js
   ```
2. Acesse `http://localhost:3000` no navegador.
3. No celular conectado ao **mesmo Wi-Fi**, clique no botão **Celular** no topo da página para ver o endereço LAN (`http://SEU_IP:3000`) e escanear o **QR Code**.

> Se o Firewall do Windows perguntar na primeira execução, permita o acesso do Node.js na rede privada para que seu celular possa acessar pela rede local.

---

## Como salvar direto no Rolo da Câmera

### 1. Por que alguns vídeos 4K/YouTube não abrem no Fotos do iPhone?
Plataformas como o YouTube entregam vídeos em **VP9** ou **AV1** (que o iOS Fotos não importa). O MediaDrop resolve isso automaticamente quando a opção **Compatível com Rolo da Câmera** está ativa:
- Se o vídeo já estiver em **H.264 ou HEVC (8-bit `yuv420p`) + AAC**, faz apenas *remux* instantâneo (`-c copy -movflags +faststart`) **sem nenhuma perda de qualidade**.
- Se apenas o áudio for incompatível (ex.: Opus), copia o vídeo original intacto e converte só o áudio para AAC 192 kbps.
- Se o vídeo for VP9/AV1/10-bit HDR, recodifica para **H.264 (`libx264 -crf 18 -pix_fmt yuv420p`) + AAC** mantendo **100% da resolução original**.

### 2. No iPhone / iOS
Existem 3 jeitos práticos:
1. **Com HTTPS (recomendado para 1 toque no navegador):** Ao publicar em nuvem ou abrir um túnel HTTPS rápido:
   ```powershell
   cloudflared tunnel --url http://localhost:3000
   ```
   O botão **"Salvar no Rolo da Câmera"** abre o menu nativo de compartilhamento do iOS (`Web Share API`) — basta tocar em **Salvar Vídeo**.
2. **Atalho do iOS ("Atalhos" / Shortcuts) — funciona até em Wi-Fi HTTP local:**
   - Passo 1: Crie um Atalho que recebe URLs da Planilha de Compartilhamento.
   - Passo 2: Adicione a ação **Obter Conteúdo da URL** apontando para:
     `http://SEU_IP:3000/api/direct?url=[Entrada do Atalho]`
   - Passo 3: Adicione a ação **Salvar no Álbum de Fotos** (Recentes).
   - Pronto! Ao clicar em Compartilhar em qualquer vídeo do Instagram, TikTok ou YouTube, seu Atalho baixa e salva direto no Rolo da Câmera.
3. **Via Downloads do Safari:** Toque em **Baixar Arquivo** &rarr; ícone de download na barra do Safari &rarr; abra o vídeo &rarr; ícone Compartilhar &rarr; **Salvar Vídeo**.

### 3. No Android (Chrome)
Toque em **Baixar Arquivo**. Os vídeos MP4 salvos na pasta `Downloads` são indexados automaticamente pela Galeria / Google Fotos.

---

## Cookies (Instagram / Vídeos privados ou restritos)
Links públicos funcionam sem login. Caso alguma conta ou post do Instagram exija autenticação, clique em **Cookies** no topo da página e importe seu arquivo `cookies.txt` no formato Netscape.

---

## Como publicar pelo GitHub como Web App (HTTPS)

> **Importante:** O *GitHub Pages* hospeda apenas páginas estáticas (HTML/CSS/JS) e **não consegue** rodar `yt-dlp`, `ffmpeg` ou `node server.js`. Porém, você pode subir este projeto para um repositório no **GitHub** e conectá-lo gratuitamente/facilmente a um host Docker (**Render** ou **Railway**), que gera o seu **Web App HTTPS** automaticamente a partir do seu repositório!

### Passo a passo (GitHub + Render ou Railway)
1. Crie um repositório no GitHub (pode ser **Privado**) e envie todos os arquivos desta pasta (`media-downloader`), **exceto** `node_modules/`, `tmp-downloads/` e `data/cookies.txt` (já listados no `.gitignore`).
2. Escolha uma das plataformas abaixo e conecte sua conta do GitHub ao repositório:
   - **Render:** clique em **New + &rarr; Blueprint** (ou *Web Service* com *Docker*) — o arquivo `render.yaml` já configura tudo automaticamente, incluindo o health check `/api/health`.
   - **Railway:** clique em **New Project &rarr; Deploy from GitHub Repo** — o arquivo `railway.json` e o `Dockerfile` já estão prontos.
3. **(Recomendado) Proteja com PIN:** nas variáveis de ambiente (*Environment Variables*) do Render/Railway, adicione:
   - `ACCESS_PIN` = `seu_pin_secreto` (ex.: `4829`). Assim só você consegue usar seu servidor.
4. Ao finalizar o deploy, abra o link `https://seu-app...` no celular:
   - **iPhone (Safari):** toque em **Compartilhar &rarr; Adicionar à Tela de Início** (o app ganha ícone nativo na tela inicial). Ao baixar qualquer vídeo, o botão **"Salvar no Rolo da Câmera"** abre a folha do iOS em 1 toque para salvar direto no app Fotos!
   - **Android (Chrome):** toque em **Instalar App** no topo. Além de ganhar ícone na tela inicial, o MediaDrop passa a aparecer no menu **Compartilhar** dentro do YouTube, Instagram e TikTok.

### Como manter Cookies do Instagram/YouTube salvos no Render (`COOKIES_TXT_B64`)
Servidores na nuvem (Render/Railway) usam IPs de datacenter, por isso o Instagram costuma exigir `cookies.txt` mesmo para Reels públicos. No plano gratuito do Render, arquivos enviados pelo modal **Cookies** são apagados quando o servidor hiberna. Para deixar permanente:
1. No computador (Chrome/Edge), faça login no Instagram/YouTube e exporte os cookies com a extensão **Get cookies.txt LOCALLY** (formato Netscape).
2. Abra o modal **Cookies** no MediaDrop, cole o conteúdo e clique em **Copiar Base64 p/ Render** (ou no PowerShell: `[Convert]::ToBase64String([IO.File]::ReadAllBytes("cookies.txt"))`).
3. No painel do Render, vá em **Environment &rarr; Add Environment Variable**, crie a chave `COOKIES_TXT_B64` com esse texto Base64 e salve. A cada inicialização o servidor restaura os cookies automaticamente!
   *(Opcional: caso use um proxy residencial, você também pode configurar a variável `PROXY_URL`.)*

---

## Deploy manual com Docker (VPS)
Para ter um link `https://` permanente acessível de qualquer lugar (4G/5G/Wi-Fi):
```bash
docker build -t mediadrop .
docker run -d -p 3000:3000 --name mediadrop mediadrop
```
Também pode ser implantado diretamente em serviços como Railway, Render ou Fly.io usando o `Dockerfile` incluído.
