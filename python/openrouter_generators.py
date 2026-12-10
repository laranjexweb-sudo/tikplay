import asyncio
import json
import os
import time
import urllib.request

import api_costs
from service_common import strip_accents

PUBLIC_BASE_URL = os.environ.get("PUBLIC_BASE_URL", "https://painel.tikplay.com.br")

async def generate_openrouter_riddle(secret_word: str, words: list, tenant_id=None) -> str:
    api_key = os.environ.get("OPENROUTER_API_KEY") or os.environ.get("OPENAI_API_KEY") or ""
    words_str = ", ".join(words)
    if api_key:
        request_started = time.perf_counter()
        metered = False
        try:
            import urllib.request
            req_body = json.dumps({
                "model": "openai/gpt-5.6-luna",
                "messages": [
                    {
                        "role": "system",
                        "content": (
                            f'Você é um mestre de charadas de um jogo de palavras estilo Contexto. A palavra secreta é "{secret_word}". '
                            f'Crie uma charada curta, em português do Brasil, de EXATAMENTE 2 frases, misteriosa e desafiadora, mas com solução justa. '
                            f'REGRAS OBRIGATÓRIAS: '
                            f'1) NUNCA escreva a palavra secreta nem sinônimos diretos dela no texto. '
                            f'2) NUNCA mencione a categoria/classe da palavra nem as características mais óbvias (ex.: se a secreta for "verão", não diga "estação", "calor" nem "praia" como resposta direta). '
                            f'3) NÃO termine perguntando diretamente o que é (evite "o que é?", "qual é a estação?", etc.); o enigma deve levar à resposta por dedução, não por definição. '
                            f'4) Use as palavras de pista abaixo de forma DISFARÇADA, como metáfora/analogia indireta, sem citá-las literalmente como dica óbvia. '
                            f'Palavras de pista: {words_str}.'
                        )
                    },
                    {
                        "role": "user",
                        "content": "Crie a charada agora para a live do TikTok sem citar a palavra secreta."
                    }
                ],
                "reasoning": {"effort": "none"},
                "max_tokens": 200
            }).encode("utf-8")
            req = urllib.request.Request(
                "https://openrouter.ai/api/v1/chat/completions",
                data=req_body,
                headers={
                    "Content-Type": "application/json",
                    "Authorization": f"Bearer {api_key}",
                    "HTTP-Referer": PUBLIC_BASE_URL,
                    "X-Title": "Jogo Contexto TikTok"
                },
                method="POST"
            )
            loop = asyncio.get_running_loop()
            with await loop.run_in_executor(None, lambda: urllib.request.urlopen(req, timeout=8)) as resp:
                res_data = json.loads(resp.read().decode("utf-8"))
                usage = res_data.get("usage") if isinstance(res_data.get("usage"), dict) else {}
                token_count = (usage.get("prompt_tokens") or 0) + (usage.get("completion_tokens") or 0)
                if tenant_id is not None:
                    api_costs.record("openrouter", "openai/gpt-5.6-luna", "riddle_generation", "token",
                        token_count, "success", (time.perf_counter() - request_started) * 1000, tenant_id,
                        actual_cost_usd=usage.get("cost"), provider_request_id=resp.headers.get("x-request-id"))
                metered = True
                text = res_data["choices"][0]["message"]["content"].strip()
                if text:
                    return text
        except Exception as exc:
            if tenant_id is not None and not metered:
                is_timeout = isinstance(exc, TimeoutError) or isinstance(getattr(exc, "reason", None), TimeoutError)
                api_costs.record("openrouter", "openai/gpt-5.6-luna", "riddle_generation", "token", 0,
                    "timeout" if is_timeout else "failed", (time.perf_counter() - request_started) * 1000, tenant_id)
            pass

    # fallback
    word_a = words[0] if len(words) > 0 else "mistério"
    word_b = words[1] if len(words) > 1 else "segredo"
    word_c = words[2] if len(words) > 2 else "charada"
    return f"Estou pensando em algo que tem relação com {word_a}, traz à mente {word_b} e se conecta com {word_c}. Você sabe o que é?"


async def generate_tres_dicas(secret_word: str, log_cb=None, tenant_id=None) -> list:
    """Gera 3 dicas progressivas (difícil → fácil) para a palavra secreta.

    Retorna uma lista de 3 strings. Fallback textual caso a API falhe.
    """
    started_at = time.perf_counter()

    def report(event, **details):
        if log_cb:
            try:
                log_cb(event, details)
            except Exception:
                pass

    api_key = os.environ.get("OPENROUTER_API_KEY") or os.environ.get("OPENAI_API_KEY") or ""
    fallback = [
        "Ixi, a inteligência artificial foi lá tratar das cabras...",
        "O sistema deu uma cochilada ouvindo moda de viola...",
        f"Rodada brinde para os rápidos! A palavra é: {secret_word.upper()}"
    ]
    if not api_key:
        report("generation.fallback", reason="api_key_unavailable", duration_ms=round((time.perf_counter() - started_at) * 1000))
        return fallback
    import urllib.request
    root_norm = strip_accents(secret_word).lower()
    root_len = max(3, len(root_norm) - 2)
    last_error_type = None
    for attempt in range(2):
        request_started = time.perf_counter()
        metered = False
        try:
            req_body = json.dumps({
                "model": "openai/gpt-4o-mini",
                "messages": [
                    {
                        "role": "system",
                        "content": (
                        f'Você cria 3 dicas progressivas para um jogo de adivinhação estilo '
                        f'charada de programa de TV. A palavra secreta é "{secret_word}". '
                        f'REGRAS DE OURO:\n'
                        f'1. PROIBIÇÃO ABSOLUTA: NUNCA use a palavra secreta, partes dela, '
                        f'plurais, conjugações ou família lexical.\n'
                        f'2. ESTILO CHARADA: Nada de tom de dicionário ("É uma palavra que..."). '
                        f'Use frases curtas, misteriosas e lógicas. Zero poesia abstrata.\n'
                        f'3. DIVERSIDADE: Cada dica deve abordar um ângulo diferente da palavra. '
                        f'NÃO repita a mesma ideia ou o mesmo verbo principal '
                        f'(ex: se a palavra for "Pedágio", não use "pagar" em todas as dicas).\n'
                        f'4. Tamanho: MÁXIMO de 8 palavras por dica.\n'
                        f'PROGRESSÃO DE DIFICULDADE:\n'
                        f'- Dica 1 (DIFÍCIL, 30pts): Muito indireta. Foque em um detalhe visual, '
                        f'um som, um material, ou um contexto distante. NUNCA entregue a função '
                        f'principal aqui.\n'
                        f'- Dica 2 (MÉDIA, 20pts): Uma característica física marcante, quem costuma '
                        f'usar, ou uma consequência prática.\n'
                        f'- Dica 3 (FÁCIL, 10pts): A função principal da palavra, uma gíria ou um '
                        f'cenário do dia a dia onde ela se encaixa perfeitamente.\n'
                        f'EXEMPLOS PARA "PEDÁGIO":\n'
                        f'  D1: "Tem cancela e luz vermelha" (Contexto visual)\n'
                        f'  D2: "Faz a viagem de carro ficar mais cara" (Consequência prática)\n'
                        f'  D3: "Fica bem no meio da rodovia" (Localização clara)\n'
                        f'EXEMPLOS PARA "REINO":\n'
                        f'  D1: "Possui um trono muito valioso" (Associação de objetos)\n'
                        f'  D2: "Tem sempre um bobo da corte animando" (Associação de pessoas)\n'
                        f'  D3: "Território onde o monarca manda em tudo" (Quase óbvia)\n'
                        f'Resposta APENAS com JSON puro: {{"dicas": ["dica1", "dica2", "dica3"]}}'
                    )
                },
                    {"role": "user", "content": "Gere as 3 dicas agora."}
                ],
                "temperature": 0.7,
                "max_tokens": 300,
                "response_format": {"type": "json_object"},
            }).encode("utf-8")
            req = urllib.request.Request(
                "https://openrouter.ai/api/v1/chat/completions",
                data=req_body,
                headers={
                    "Content-Type": "application/json",
                    "Authorization": f"Bearer {api_key}",
                    "HTTP-Referer": PUBLIC_BASE_URL,
                    "X-Title": "Jogo 3 Dicas TikTok"
                },
                method="POST"
            )
            loop = asyncio.get_running_loop()
            with await loop.run_in_executor(None, lambda: urllib.request.urlopen(req, timeout=10)) as resp:
                res_data = json.loads(resp.read().decode("utf-8"))
                usage = res_data.get("usage") if isinstance(res_data.get("usage"), dict) else {}
                token_count = (usage.get("prompt_tokens") or 0) + (usage.get("completion_tokens") or 0)
                if tenant_id is not None:
                    api_costs.record("openrouter", "openai/gpt-4o-mini", "tres_tips_generation", "token",
                        token_count, "success", (time.perf_counter() - request_started) * 1000, tenant_id,
                        actual_cost_usd=usage.get("cost"), provider_request_id=resp.headers.get("x-request-id"))
                metered = True
                text = res_data["choices"][0]["message"]["content"].strip()
                parsed = json.loads(text)
                dicas = [str(d).strip() for d in parsed.get("dicas", [])]
                # Capitaliza a primeira letra de cada dica
                dicas = [d[0].upper() + d[1:] if d else d for d in dicas]
                if len(dicas) >= 3 and all(dicas):
                    # Reforço da regra de ouro: descarta se alguma dica contém a raiz/derivação
                    cleaned = [strip_accents(d).lower() for d in dicas]
                    used_root = any(root_norm[:root_len] in c for c in cleaned)
                    if not used_root:
                        report("generation.completed", attempts=attempt + 1,
                               duration_ms=round((time.perf_counter() - started_at) * 1000))
                        return dicas[:3]
        except Exception as exc:
            if tenant_id is not None and not metered:
                is_timeout = isinstance(exc, TimeoutError) or isinstance(getattr(exc, "reason", None), TimeoutError)
                api_costs.record("openrouter", "openai/gpt-4o-mini", "tres_tips_generation", "token", 0,
                    "timeout" if is_timeout else "failed", (time.perf_counter() - request_started) * 1000, tenant_id)
            last_error_type = type(exc).__name__
            continue
    report("generation.fallback", reason=last_error_type or "invalid_provider_response",
           attempts=2, duration_ms=round((time.perf_counter() - started_at) * 1000))
    return fallback
