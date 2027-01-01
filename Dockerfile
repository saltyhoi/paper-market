FROM python:3.12-slim
RUN apt-get update && apt-get install -y --no-install-recommends tzdata \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY app.js index.html paper_account.py server.py ./
ENV PAPER_MARKET_HOST=0.0.0.0 PAPER_MARKET_DATA_DIR=/data PYTHONUNBUFFERED=1
EXPOSE 8765
CMD ["python", "-B", "server.py"]
