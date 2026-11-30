FROM python:3.12-slim

# ffmpeg is required to convert browser-recorded WebM/Opus or MP4 audio
# into the 16kHz mono WAV that Wispr Flow's REST API requires.
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg wget \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY main.py .

EXPOSE 3000
CMD ["uvicorn", "main:app", "--host", "0.0.0.0", "--port", "3000"]
