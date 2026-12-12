FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 UV_COMPILE_BYTECODE=1 UV_LINK_MODE=copy
COPY --from=ghcr.io/astral-sh/uv:0.8 /uv /bin/uv
WORKDIR /app

COPY pyproject.toml uv.lock ./
RUN uv sync --frozen --no-dev --no-install-project
COPY . .
RUN uv run --no-dev python manage.py collectstatic --noinput

ENV PORT=8000 WEB_CONCURRENCY=2
EXPOSE 8000
# Threads suit this I/O-bound API (it mostly waits on ORS and Open-Meteo).
CMD uv run --no-dev gunicorn config.wsgi --bind 0.0.0.0:$PORT --workers $WEB_CONCURRENCY --threads 8 --timeout 60 --access-logfile -
