"""用 Qwen3-TTS 在本机（Apple 芯片的 Mac）把朗读稿录成音频，不联网收费。

用法：python speak.py 朗读稿.json 输出目录 [笔记名 ...]
朗读稿由 export.js 生成。念过的句子存在 输出目录/.cache，中断后重跑会接着做。
"""
import hashlib
import json
import re
import subprocess
import sys
import time
from pathlib import Path

import mlx.core as mx
import numpy as np
from mlx_audio.tts.utils import load_model
from scipy.io import wavfile

MODEL = 'mlx-community/Qwen3-TTS-12Hz-1.7B-CustomVoice-bf16'
SPEAKER = 'Serena'
STYLE = '用自然、放松的语气朗读，像在给朋友讲自己的读书笔记，语速适中，停顿自然。'
RATE = 24000
LONGEST = 140  # 一次念的字数，太长容易跑偏
PAUSE = {'piece': 0.2, 'block': 0.45, 'heading': 0.8}  # 秒


def pieces(text):
    out = []
    for sentence in re.findall(r'[^。！？；!?;]+[。！？；!?;”’」』）)]*|[。！？；!?;]+', text):
        while len(sentence) > LONGEST:
            cuts = [m.end() for m in re.finditer(r'[，、：,:]|\. | ', sentence[:LONGEST]) if m.end() > 20]
            cut = cuts[-1] if cuts else LONGEST
            out.append(sentence[:cut])
            sentence = sentence[cut:]
        if out and len(out[-1]) + len(sentence) <= LONGEST:
            out[-1] += sentence
        else:
            out.append(sentence)
    return [p.strip() for p in out if re.search(r'\w', p)]


def weight(text):
    """大致的音节数，用来判断录音长度是否正常。"""
    return len(re.findall(r'[\u4e00-\u9fff]', text)) + 1.8 * len(re.findall(r'[A-Za-z]+', text)) + len(re.findall(r'\d', text)) + 1


def trim(wave):
    loud = np.flatnonzero(np.abs(wave) > 0.008)
    if not len(loud):
        return wave[:0]
    return wave[max(0, loud[0] - RATE // 50):loud[-1] + RATE // 12]


def speak(model, text, cache):
    file = cache / (hashlib.sha1(f'{MODEL}|{SPEAKER}|{STYLE}|{text}'.encode()).hexdigest() + '.npy')
    if file.exists():
        return np.load(file).astype(np.float32) / 32767
    language = 'chinese' if re.search(r'[\u4e00-\u9fff]', text) else 'english'
    best = None
    for seed in (7, 8, 9, 10):
        mx.random.seed(seed)
        limit = int(weight(text) * 0.6 * 12.5) + 40  # 每秒 12.5 个音频单位
        parts = [np.array(r.audio, dtype=np.float32).reshape(-1) for r in model.generate_custom_voice(
            text=text, speaker=SPEAKER, language=language, instruct=STYLE, max_tokens=limit)]
        wave = trim(np.concatenate(parts)) if parts else np.zeros(0, np.float32)
        pace = len(wave) / RATE / weight(text)
        if best is None or abs(pace - 0.23) < abs(best[0] - 0.23):
            best = (pace, wave)
        if 0.12 <= pace <= 0.42 or (weight(text) < 6 and 0 < pace < 0.8):
            break
    else:
        print(f'  长度不正常，请听一下：{best[0]:.2f} 秒/字 {text[:40]}', flush=True)
    wave = best[1]
    peak = np.sqrt(np.mean(wave ** 2)) if len(wave) else 0
    if peak:
        wave = np.clip(wave * min(0.08 / peak, 3), -0.98, 0.98)  # 每句音量一致
    np.save(file, (wave * 32767).astype(np.int16))
    return wave


def main():
    notes = json.loads(Path(sys.argv[1]).read_text())
    out = Path(sys.argv[2])
    wanted = sys.argv[3:]
    cache = out / '.cache'
    cache.mkdir(parents=True, exist_ok=True)
    model = load_model(MODEL)
    for note in notes:
        name = note['name']
        if wanted and name not in wanted:
            continue
        info = out / f'{name}.json'
        if info.exists() and json.loads(info.read_text())['hash'] == note['hash']:
            continue
        began = time.time()
        waves, starts, at = [], [], 0
        for block in note['blocks']:
            starts.append(round(at / RATE, 2))
            parts = pieces(block['text'])
            for i, piece in enumerate(parts):
                gap = PAUSE['piece'] if i < len(parts) - 1 else PAUSE['heading' if block['heading'] else 'block']
                wave = np.concatenate([speak(model, piece, cache), np.zeros(int(RATE * gap), np.float32)])
                waves.append(wave)
                at += len(wave)
        wav = out / f'{name}.wav'
        wavfile.write(wav, RATE, (np.concatenate(waves) * 32767).astype(np.int16))
        subprocess.run(['afconvert', '-f', 'm4af', '-d', 'aac', '-b', '48000', str(wav), str(out / f'{name}.m4a')], check=True)
        wav.unlink()
        from urllib.parse import quote
        info.write_text(json.dumps({'file': f'/audio/{quote(name)}.m4a', 'hash': note['hash'], 'starts': starts}))
        seconds = at / RATE
        print(f'{name}：{seconds / 60:.1f} 分钟音频，用了 {(time.time() - began) / 60:.1f} 分钟', flush=True)


main()
