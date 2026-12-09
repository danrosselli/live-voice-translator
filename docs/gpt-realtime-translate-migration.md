# Migração para `gpt-realtime-translate`

> Documento de planejamento: substituição completa do modelo `gpt-realtime-1.5`
> pelo modelo dedicado de tradução `gpt-realtime-translate` da OpenAI.
>
> Referência: [Build Live Translation Apps with gpt-realtime-translate](https://developers.openai.com/cookbook/examples/voice_solutions/realtime_translation_guide)
>
> **Próximo candidato avaliado:** [Soniox — avaliação como alternativa](soniox-evaluation.md)
> (tradução bidirecional nativa, glossários, custo menor; exige transporte
> WebSocket/PCM e pipeline de TTS para a voz traduzida).

## 1. Decisão

**Substituição total, não opção.** O modelo `gpt-realtime-1.5` (genérico, com
prompt de intérprete e interação por turnos) será removido do fluxo de
tradução. Todo o pipeline passa a usar `gpt-realtime-translate`, que:

- Foi treinado especificamente para interpretação simultânea (não responde
  perguntas, só traduz)
- Traduz de forma **contínua**, sem turnos, VAD ou `response.create` —
  latência menor em fala contínua
- **Detecta automaticamente o idioma de origem** (70+ idiomas de entrada)
- Adapta a voz traduzida ao tom e estilo do falante original
- Entrega transcrições dos dois lados: idioma original
  (`session.input_transcript.delta`) e tradução
  (`session.output_transcript.delta`)

### Estratégia de idiomas

| Prioridade | Idiomas | Tratamento |
|---|---|---|
| Principal | **Inglês** e **Português** | Suporte garantido, testado, primeiro na lista da UI |
| Bônus | Espanhol, francês, japonês, russo, chinês, alemão, coreano, hindi, indonésio, vietnamita, italiano | Suportados pelo modelo (13 idiomas de saída no total); aparecem na lista após EN/PT |

O idioma de **origem** deixa de ser configurável: o modelo detecta
automaticamente entre os 70+ idiomas suportados. O usuário escolhe apenas o
**idioma de destino** (output).

## 2. O que muda na API

### Endpoints

| Uso atual | Novo |
|---|---|
| `POST /v1/realtime/calls?model=gpt-realtime-1.5` (WebRTC) | `POST /v1/realtime/translations/calls` (WebRTC) |
| — | `POST /v1/realtime/translations/client_secrets` (opcional: mint de secret efêmero) |
| — | `wss://api.openai.com/v1/realtime/translations?model=gpt-realtime-translate` (WebSocket, não usado inicialmente) |

### Configuração de sessão (`session.update`)

**Antes** (`src/realtime.js`, data channel `oai-events`):

```json
{
  "type": "session.update",
  "session": {
    "type": "realtime",
    "model": "gpt-realtime-1.5",
    "output_modalities": ["audio"],
    "audio": {
      "input": {
        "turn_detection": { "type": "semantic_vad", "eagerness": "high", "create_response": true, "interrupt_response": true }
      },
      "output": { "voice": "marin" }
    },
    "instructions": "Act only as a simultaneous interpreter from X to Y..."
  }
}
```

**Depois:**

```json
{
  "type": "session.update",
  "session": {
    "audio": {
      "input": {
        "transcription": { "model": "gpt-realtime-whisper" },
        "noise_reduction": { "type": "near_field" }
      },
      "output": { "language": "pt" }
    }
  }
}
```

Sem `instructions`, sem `voice`, sem `turn_detection`, sem
`input_audio_buffer.commit` / `response.create` (o modo `manualChunkMs` é
removido — não existe mais ciclo de resposta).

### Mapeamento de eventos

| Evento atual (`gpt-realtime-1.5`) | Novo evento (`gpt-realtime-translate`) |
|---|---|
| `response.output_audio_transcript.delta` | `session.output_transcript.delta` |
| `response.output_audio_transcript.done` | `session.output_transcript.done` |
| — (não existia) | `session.input_transcript.delta` / `.done` (transcrição do idioma original, via whisper) |
| `response.created` / `response.done` | Removidos (sem ciclo de resposta) |
| `session.output_audio.delta` | (apenas WebSocket; no WebRTC o áudio chega como track remota, como hoje) |

## 3. Mudanças por arquivo

### `src/realtime.js`

- Trocar `REALTIME_MODEL` / `REALTIME_URL` para o endpoint de traduções
- Reescrever o payload de `session.update` (seção 2)
- Substituir o handler do data channel: novos nomes de eventos; expor as
  **duas** transcrições (original e tradução) via `onTranscript` — assinatura
  sugerida: `onTranscript({ source, translated })`
- Remover: `verbatim`, `manualChunkMs`, `responseInProgress`, lógica de commit
  periódico
- Manter: conexão WebRTC, troca de SDP, `onOutputTrack`, detecção de
  desconexão e reconexão

### `src/background.js`

- Atualizar `REALTIME_MODEL` / `REALTIME_URL` e o handler
  `CONFERENCE_REALTIME_SDP` para o novo endpoint
- Opcional (recomendado pelo cookbook): mint de **client secret efêmero** via
  `/v1/realtime/translations/client_secrets` no background, para que nem o
  proxy de SDP precise carregar a key por chamada
- `TEST_API_KEY`: validar contra o modelo novo
  (`/v1/models/gpt-realtime-translate`)

### `src/conference-content-module.js`

- Nenhuma mudança estrutural: continua capturando o microfone, criando o
  `<audio>` oculto e despachando `live-voice:translated-track`
- Ajustar o callback de transcrição para o novo formato (original + tradução)

### `src/offscreen.js`

- Mapear os novos eventos para a transcrição ao vivo e para o objeto `meeting`
- **Bônus**: a transcrição do idioma original permite notas/resumo na língua
  falada mesmo quando a tradução vai para outro idioma
- Remover referências a `verbatim` e `manualChunkMs`
- O resumo via `/v1/responses` continua funcionando (recebe o transcript)

### `src/config.js`

- Remover: `sourceLanguage`, `mediaSourceLanguage`, `outgoingVoice`,
  `incomingVoice` (não há seleção de voz nem idioma de origem no novo modelo)
- Adicionar: `targetLanguage` com código de idioma (`"en"`, `"pt"`, ...) em vez
  de nome por extenso; `mediaTargetLanguage` idem
- Migração de preferências existentes: se `targetLanguage` salvo for um nome
  ("Portuguese"), mapear para o código correspondente no primeiro load

### `src/options.html` / `src/options.js` / `src/popup.html` / `src/popup.js`

- Seletor de **idioma de destino** com EN e PT no topo, depois os outros 11
- Remover seletores de idioma de origem e de voz
- Ajustar textos/i18n (`src/i18n.js`) para refletir "idioma de destino" e
  detecção automática de origem

### `manifest.json`

- Sem mudanças de permissão (host `https://api.openai.com/*` já cobre os
  novos endpoints)

## 4. Comportamentos a conhecer (limitações do modelo)

1. **Fala no idioma de destino não é traduzida.** Se o falante já fala no
   idioma de saída, o modelo pode ficar em silêncio naquele trecho. Em
   conversas com idiomas misturados, isso pode parecer "falha". Mitigação
   recomendada pelo cookbook: **ducking** do áudio original em vez de mutar
   completamente — manter o áudio da conferência audível em volume reduzido
   enquanto a tradução toca
2. **Sem prompts customizados, glossários ou guias de pronúncia.** Nomes e
   termos técnicos devem ser testados diretamente
3. **Sem seleção de voz** — a voz segue o falante original (dynamic voice
   adaptation)
4. **13 idiomas de saída apenas.** EN e PT estão cobertos; qualquer idioma
   fora da lista não poderá ser destino

## 5. Checklist de implementação

- [ ] Atualizar `src/realtime.js` (endpoint, session.update, eventos)
- [ ] Atualizar `src/background.js` (proxy SDP, TEST_API_KEY)
- [ ] Atualizar `src/conference-content-module.js` (formato de transcrição)
- [ ] Atualizar `src/offscreen.js` (transcrição dupla, notas, remoção de verbatim)
- [ ] Atualizar `src/config.js` (novos defaults, migração de preferências)
- [ ] Atualizar UI de opções e popup (idioma de destino EN/PT primeiro, remover voz/origem)
- [ ] Atualizar `src/i18n.js` (textos dos 5 idiomas de interface)
- [ ] Implementar ducking do áudio original (mitigação de idioma misto)
- [ ] Atualizar testes em `tests/` (mock dos novos eventos)
- [ ] Atualizar `README.md`, `CHROME_WEB_STORE.md` e `PRIVACY.md`

## 6. Plano de teste

1. **Unidade**: `node --test tests/` com os eventos novos mockados
2. **EN → PT**: reunião no Meet com duas contas; falante em inglês, ouvinte
   com destino `pt` — validar áudio traduzido, transcrição dupla no painel e
   notas
3. **PT → EN**: direção inversa, incluindo tradução de saída (microfone →
   `replaceTrack()` no Meet)
4. **Idioma misto**: falar frases misturando EN/PT e confirmar que o ducking
   mantém o áudio original audível nos trechos não traduzidos
5. **Bônus**: repetir 1–2 cenários com destino em espanhol ou russo
6. **Reconexão**: derrubar a rede no meio da sessão e validar o retry
7. **Latência**: comparar subjetivamente o atraso fala→tradução contra a
   versão anterior (espera-se melhora por não haver ciclo de turnos)
