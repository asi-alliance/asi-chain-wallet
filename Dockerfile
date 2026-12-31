# Build stage
FROM node:22-alpine as builder

# Set working directory
WORKDIR /app

# Install dependencies for node-gyp, canvas, and USB support
RUN apk add --no-cache \
    git \
    make \
    g++ \
    cairo-dev \
    jpeg-dev \
    pango-dev \
    giflib-dev \
    pixman-dev \
    eudev-dev \
    libusb-dev \
    linux-headers

# Copy package files
COPY package*.json ./

# Install dependencies
RUN npm ci

# Copy source code
COPY . .

# Copy env example as .env if it doesn't exist
RUN if [ ! -f .env ]; then cp .env.example .env; fi

# Build the application
RUN npm run build

# Production stage
FROM nginx:alpine

COPY --from=builder /app/build /usr/share/nginx/html
COPY nginx.conf.template /etc/nginx/conf.d/default.conf

EXPOSE 80
