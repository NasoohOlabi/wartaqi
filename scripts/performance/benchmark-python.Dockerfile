FROM python:3.13-slim
RUN pip install --no-cache-dir openpyxl==3.1.5 ruff==0.15.12
WORKDIR /workspace
