# The search server with its index, serving database and web UI baked in. The context is
# assembled by deploy/azure.sh; nothing is compiled in the image.
FROM ubuntu:24.04
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY serve.db /app/data/serve.db
COPY index /app/data/index
COPY web /app/web
COPY aliases.txt /app/aliases.txt
COPY models /app/models
COPY cardsearch /app/cardsearch
ENV CARDSEARCH_WEB=/app/web CARDSEARCH_ALIASES=/app/aliases.txt CARDSEARCH_MODELS=/app/models
EXPOSE 8080
CMD ["/app/cardsearch", "serve", "--db", "/app/data/serve.db", "--index", "/app/data/index", "--port", "8080"]
