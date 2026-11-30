# CodeLock API service: Spring Boot backend. Build context: repository root.

FROM maven:3.9-eclipse-temurin-17 AS build
WORKDIR /build
COPY backend/pom.xml ./
RUN mvn -B -q dependency:go-offline
COPY backend/src ./src
RUN mvn -B -q -DskipTests package && cp target/backend-*.jar /build/app.jar

FROM eclipse-temurin:17-jre-alpine
RUN apk add --no-cache bash \
    && addgroup -S codelock && adduser -S codelock -G codelock
COPY --from=build /build/app.jar /app/app.jar
COPY deploy/render/api-start.sh /usr/local/bin/api-start
RUN chmod 755 /usr/local/bin/api-start
# Sized for Render's 512 MB free instance.
ENV TZ=UTC \
    AUDIO_STORAGE_DIR=/tmp/codelock-recordings \
    JAVA_TOOL_OPTIONS="-XX:MaxRAMPercentage=50 -XX:+UseSerialGC -Xss512k -XX:MaxMetaspaceSize=160m -XX:ReservedCodeCacheSize=40m -XX:TieredStopAtLevel=1 -XX:+ExitOnOutOfMemoryError"
USER codelock
CMD ["/usr/local/bin/api-start"]
