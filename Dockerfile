FROM python:3.13-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    ROOT=/srv \
    PORT=8080

WORKDIR /srv

COPY . /srv

EXPOSE 8080

CMD ["python3", "tools/serve.py", "--root", "/srv", "--port", "8080"]
