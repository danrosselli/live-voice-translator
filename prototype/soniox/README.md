# Protótipo Soniox — tradução bidirecional de fala

Prova de conceito isolada do pipeline descrito em
[`docs/soniox-evaluation.md`](../../docs/soniox-evaluation.md): STT em tempo
real com `translation.two_way` + TTS em streaming, direto do navegador.
**Não altera a extensão** — todo o código vive nesta pasta.

## Como executar

`getUserMedia` exige contexto seguro — sirva a pasta por HTTP local:

```bash
cd prototype/soniox
bun serve.js          # ou: python3 -m http.server 8787
# abra http://localhost:8787
```

1. Cole uma API key da Soniox (Console → API keys). Ela fica só no
   `localStorage` desta página e vai direto à Soniox (em produção, usar
   *temporary API keys* mintadas no backend).
2. Escolha o par de idiomas (A/B) e as vozes TTS (nomes do catálogo da
   Soniox — qualquer voz fala qualquer idioma).
3. Clique **Iniciar** e fale em qualquer um dos dois idiomas. A tradução de
   cada lado toca nos alto-falantes; use fones de ouvido (o microfone captura
   o áudio tocado).

## O que medir

- **Latência por segmento**: ms entre o primeiro token de tradução e o
  primeiro chunk de áudio do TTS (painel "Métricas de latência", com média);
- **Qualidade** da tradução com `two_way` (inclui troca de idioma no meio da
  frase);
- **Palavras isoladas** ("cat, dog…"): a transcrição de entrada é garantida —
  comparar com o comportamento do `gpt-realtime-translate`;
- **Estabilidade** da conexão WebSocket em falas longas.

## Arquitetura do protótipo

```
mic → ScriptProcessor → PCM s16le 16 kHz mono ──▶ WS stt-rt (translation.two_way)
                                                        │ tokens JSON
                     ┌──────────────────────────────────┘
                     │  translation_status: "original" → transcript
                     │  translation_status: "translation" → buffer por idioma
                     ▼
        pausa de 900 ms / 400 chars → segmento fechado
                     │
                     ▼
        WS tts-rt (1 conexão, 1 stream por segmento, voice por idioma)
                     │
                     ▼
        áudio PCM s16le 24 kHz (base64) → AudioBuffer → alto-falante
```

Detalhes de protocolo em [`docs/soniox-evaluation.md`](../../docs/soniox-evaluation.md)
e em docs.soniox.com (`stt/rt/real-time-transcription`,
`translation/stt-translation/rt-translation`, `tts/rt/real-time-generation`,
`authentication/websocket-authentication`).

## Limitações conhecidas do protótipo

- `ScriptProcessorNode` (deprecado) no lugar de AudioWorklet — suficiente
  para medir latência e qualidade;
- Sem captura da aba da conferência (só microfone) — o teste com reunião real
  vem depois da validação do loop básico;
- Sem reconexão automática e sem temporary API keys (key direta no cliente);
- Sem `replaceTrack` no meeting — a voz traduzida toca localmente; o roteamento
  para a reunião é o próximo passo após a validação.
