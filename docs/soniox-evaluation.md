# Avaliação: Soniox como alternativa ao `gpt-realtime-translate`

> Análise da plataforma [Soniox](https://soniox.com/) como substituta (ou
> complemento) do pipeline atual de tradução de voz do Live Voice Translator.
> Dados coletados de soniox.com, docs.soniox.com e soniox.com/pricing em
> dezembro de 2026. Preços e modelos devem ser revalidados antes de decidir.

## 1. Resumo executivo

A Soniox é uma plataforma de Speech AI (STT + TTS + tradução) com **uma única
API e uma chave de cobrança**. A tradução de fala **não é um modelo separado**:
é uma extensão da API de STT em tempo real, ativada com um campo `translation`
na configuração da sessão. A tradução de **voz** (speech-to-speech) é montada
combinando STT+tradução com o TTS em streaming da própria Soniox.

**Pontos fortes para o nosso caso:**

- Modo **`two_way` nativo** — tradução bidirecional entre dois idiomas em uma
  única sessão (resolve elegantemente o problema dos dois destinos que
  motivou a configuração "You hear / Participant hears");
- **Transcreve sempre** cada palavra falada, independentemente da tradução —
  não há o problema de "palavras isoladas retidas" do
  `gpt-realtime-translate` (o transcript de entrada é garantido);
- Tokens de tradução chegam **no meio da frase** (word-by-word), sem esperar
  fim de sentença;
- **Glossários/contexto** (`context.translation_terms`) — nomes, termos
  técnicos e traduções específicas, recurso que a OpenAI não oferece;
- 60+ idiomas e 3.600+ pares (contra 13 idiomas de saída da OpenAI),
  identificação automática de idioma e troca de idioma no meio da frase;
- Preço: STT em tempo real ≈ **US$ 0,12/hora** (a Soniox compara com
  `gpt-realtime-whisper` da OpenAI a US$ 1,02/hora — 88% menos); TTS ≈
  **US$ 0,70/hora** de fala gerada; tradução é cobrada como tokens de texto
  de saída (US$ 4,00/1M). Uma sessão bidirecional completa ficaria na faixa
  de **~US$ 1,60–1,70/hora** (2× STT + 2× TTS), contra a cobrança de áudio
  tempo-real da OpenAI (significativamente mais alta — validar preço atual
  do `gpt-realtime-translate` antes de decidir).

**Pontos de atenção:**

- **Não há WebRTC**: o transporte é WebSocket com áudio PCM bruto. A troca
  SDP atual com a OpenAI seria substituída por captura de áudio → PCM → WS,
  o que exige mais código de transporte (AudioWorklet no offscreen/content
  script);
- **A voz traduzida é um pipeline** (texto traduzido → TTS em streaming), não
  saída direta do modelo: exige gerenciar fila de texto → stream de TTS →
  áudio, com keep-alive;
- **A voz não imita o falante**: escolhe-se uma voz fixa por idioma (a OpenAI
  adapta o tom ao falante original);
- Autenticação no WebSocket usa Bearer — para não embutir a key no cliente, a
  Soniox oferece **temporary API keys** (análogo aos client secrets efêmeros
  da OpenAI).

## 2. Como funciona a tradução (STT + translation)

Endpoint WebSocket: `wss://stt-rt.soniox.com/transcribe-websocket`
(Authorization: `Bearer <api_key>`). A tradução é um bloco na config inicial:

```json
{
  "model": "stt-rt-v6",
  "audio_format": "auto",
  "enable_endpoint_detection": true,
  "max_endpoint_delay_ms": 500,
  "translation": { "type": "one_way", "target_language": "pt" }
}
```

Modos disponíveis:

- **`one_way`**: fala detectada → um idioma de destino (legendas, reuniões);
- **`two_way`**: bidirecional entre dois idiomas —
  `{ "type": "two_way", "language_a": "pt", "language_b": "en" }`. Cada lado
  fala naturalmente; os tokens indicam para qual lado cada tradução pertence.

Formato do token (mesmo stream, mesmo WebSocket):

| Campo | Descrição |
|---|---|
| `text` | texto do token |
| `translation_status` | `"none"` (não traduzido), `"original"` (fala) ou `"translation"` (tradução) |
| `language` | idioma do token |
| `source_language` | idioma original (só em tokens traduzidos) |
| `start_ms` / `end_ms` | timestamps nos tokens falados (alinhamento com o áudio) |

Tokens de transcrição chegam primeiro; os de tradução seguem, chunk a chunk,
**sem esperar a frase completa**. Tokens não são 1:1 entre original e
tradução.

Recursos adicionais: `language_hints`, `enable_language_identification`,
diarização de falantes e `context.translation_terms` (glossário):

```json
{
  "context": {
    "translation_terms": [
      { "source": "MRI", "target": "RM" }
    ]
  }
}
```

## 3. Speech-to-speech (voz traduzida)

A voz traduzida é montada com o TTS em tempo real da Soniox
(`wss://tts-rt.soniox.com/...`): tokens de tradução são enviados como chunks
de texto e o TTS devolve áudio (base64/PCM) **antes da frase terminar**. O
demo oficial da Soniox (`soniox-speech-to-speech-translation`) usa exatamente
esse padrão: um backend FastAPI com cinco coroutines (pipe de áudio → STT,
handler de tokens, fila → TTS, pipe de áudio → browser, keep-alive do TTS).

Para o Live Voice Translator, o mapeamento seria:

| Direção | Hoje (OpenAI) | Com Soniox |
|---|---|---|
| Participante → você | Sessão WebRTC de entrada (tab audio) | Tokens `translation` para `language_a` → TTS → alto-falante |
| Você → participante | Sessão WebRTC de saída (mic) + replaceTrack | Tokens `translation` para `language_b` → TTS → faixa enviada ao meeting |
| Sessões | 2 sessões WebRTC independentes | **1 sessão STT `two_way`** (áudio misturado localmente) + 2 streams de TTS |

A sessão única `two_way` recebendo o áudio misturado (microfone + aba,
combinados via Web Audio) simplifica a arquitetura — mas exige validar se a
qualidade de reconhecimento com áudio misturado (voz local + remota no mesmo
canal) é adequada; o alternativa conservadora é manter duas sessões `one_way`
(uma por direção), como hoje.

## 4. Comparação com o pipeline atual

| Critério | `gpt-realtime-translate` (OpenAI) | Soniox (STT+translation+TTS) |
|---|---|---|
| Transporte | WebRTC (troca de SDP) | WebSocket + PCM manual |
| Bidirecional | 2 sessões, 1 destino cada | 1 sessão `two_way` (ou 2 `one_way`) |
| Voz traduzida | Saída direta do modelo, imita o falante | Pipeline TTS separado, voz fixa escolhida |
| Palavras isoladas | Podem ficar retidas (sem tradução) | Sempre transcritas; tradução por segmento |
| Glossário/contexto | Não suportado | `context.translation_terms` |
| Idiomas de saída | 13 | 60+ (3.600+ pares) |
| Latência | Menor (saída direta) | Maior (STT → tradução → TTS), mas tokens mid-sentence compensam |
| Custo/hora (aprox.) | Cobrança de áudio realtime da OpenAI (validar) | ~US$ 0,24 STT (2 direções) + ~US$ 1,40 TTS (2 direções) |
| Chave no cliente | Client secret efêmero (suportado) | Temporary API keys (suportado) |

## 5. Esforço estimado de integração

1. **Transporte de áudio**: capturar PCM (16 kHz) via AudioWorklet e enviar
   pelo WebSocket — substitui a troca SDP em [`src/realtime.js`](../src/realtime.js);
2. **Parser de tokens**: consumir o stream de tokens com
   `translation_status` e reconstruir falas (análogo ao que hoje fazemos com
   `session.*_transcript.delta`);
3. **Pipeline de TTS**: segunda conexão WebSocket, fila de chunks de texto,
   reprodução do PCM recebido (e `replaceTrack` no meeting com o áudio do
   TTS — hoje a faixa vem do WebRTC da OpenAI);
4. **Config/UI**: `two_way` elimina a necessidade de dois destinos separados
   (voltaria a um único par de idiomas); glossário poderia virar um campo nas
   configurações;
5. **Chave**: mint de temporary API key no background (análogo ao proxy SDP
   atual).

Estimativa: reescrita comparável à migração para `gpt-realtime-translate`,
concentrada no transporte e no pipeline de TTS. A camada de UI/estado
(offscreen, popup, histórico) permanece.

## 6. Protótipo

Um protótipo funcional e isolado da extensão vive em [`prototype/soniox/`](../prototype/soniox/README.md):
página única que captura o microfone, transmite PCM 16 kHz para o STT com
`translation.two_way`, roteia tokens de tradução por idioma para streams do
TTS (`tts-rt`, 1 conexão multiplexada) e reproduz o áudio traduzido, medindo a
latência por segmento (1º token de tradução → 1º chunk de áudio). Serve para
validar qualidade, latência e estabilidade antes de qualquer migração.

## 7. Conclusão

A Soniox resolve **por design** três limitações que sentimos no
`gpt-realtime-translate`: bidirecionalidade nativa (`two_way`), transcrição
garantida de toda fala (incluindo palavras isoladas) e glossários. O custo é
a perda do WebRTC (transporte manual de PCM) e do pipeline de TTS para a voz
traduzida, com latência composta maior — mitigada pelo streaming mid-sentence
do TTS. Recomendação: prototipo de prova de conceito com a sessão `two_way` +
TTS antes de decidir a migração, medindo latência fim-a-fala→fim-tradução
contra o pipeline atual.

## Referências

- Speech Translation (visão geral): https://docs.soniox.com/translation
- Tradução em tempo real: https://docs.soniox.com/translation/stt-translation/rt-translation
- Modos one-way/two-way e formato de tokens: https://docs.soniox.com/translation/stt-translation
- Speech-to-speech: https://docs.soniox.com/translation/speech-to-speech (demo: `soniox-speech-to-speech-translation`)
- Blog (arquitetura do tradutor speech-to-speech): https://soniox.com/blog/speech-to-speech-translation
- Preços: https://soniox.com/pricing
