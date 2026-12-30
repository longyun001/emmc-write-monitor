FROM python:3.12-alpine
WORKDIR /app
COPY monitor.py .
USER 65532:65532
ENTRYPOINT ["python3","-B","-u","monitor.py","--output","/data"]
