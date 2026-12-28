# Web Gource — Web app + Android WebView app
# Overridable variables: ANDROID_HOME, JAVA_HOME, ADB, GRADLE_FLAGS.
SHELL := /usr/bin/env bash
.DEFAULT_GOAL := help

ANDROID_DIR := $(CURDIR)/android
ANDROID_HOME ?= $(HOME)/android-sdk
export ANDROID_HOME
ADB ?= $(ANDROID_HOME)/platform-tools/adb
GRADLE_FLAGS ?= --no-daemon
APK_DEBUG := $(ANDROID_DIR)/app/build/outputs/apk/debug/app-debug.apk
APK_RELEASE := $(ANDROID_DIR)/app/build/outputs/apk/release/app-release.apk
APK_RELEASE_UNSIGNED := $(ANDROID_DIR)/app/build/outputs/apk/release/app-release-unsigned.apk
APK_OUT := $(CURDIR)/WebGource-debug.apk
APK_RELEASE_OUT := $(CURDIR)/WebGource-release.apk
JDK_FALLBACK ?= $(HOME)/.jdks/jdk-21.0.13.1+2
ifneq ($(wildcard $(JDK_FALLBACK)/bin/javac),)
ifeq ($(wildcard $(JAVA_HOME)/bin/javac),)
JAVA_HOME := $(JDK_FALLBACK)
endif
endif
export JAVA_HOME

.PHONY: help install dev build typecheck preview test deploy android-debug android-release android-install android-test android-lint android-clean clean all

help:
	@echo "Web Gource — make targets"
	@echo "  make install          npm install"
	@echo "  make dev              Vite HTTPS dev server"
	@echo "  make build            typecheck + production web build"
	@echo "  make typecheck        vue-tsc"
	@echo "  make preview          Vite preview"
	@echo "  make test             Vitest suite"
	@echo "  make deploy           Build and publish web app to gh-pages"
	@echo "  make android-debug    Build web app + debug APK -> ./WebGource-debug.apk"
	@echo "  make android-release  Build web app + signed release APK -> ./WebGource-release.apk"
	@echo "  make android-test     Android JVM unit tests"
	@echo "  make android-install  Build, install and launch debug APK via adb"
	@echo "  make android-lint     Android lintDebug"
	@echo "  make android-clean    Clean Android build outputs"
	@echo "  make all              build + android-debug"

install:
	npm install

dev:
	npm run dev

build:
	npm run build

typecheck:
	npm run typecheck

preview:
	npm run preview

test:
	npm test

deploy:
	npm run deploy

android-debug: build
	cd $(ANDROID_DIR) && ./gradlew assembleDebug -PskipWebBuild $(GRADLE_FLAGS)
	cp $(APK_DEBUG) $(APK_OUT)
	ls -lh $(APK_OUT)

android-release: build
	cd $(ANDROID_DIR) && ./gradlew assembleRelease -PskipWebBuild $(GRADLE_FLAGS)
	@if [ -f "$(APK_RELEASE)" ]; then \
		cp "$(APK_RELEASE)" "$(APK_RELEASE_OUT)"; \
		ls -lh "$(APK_RELEASE_OUT)"; \
	else \
		ls -lh $(APK_RELEASE_UNSIGNED) 2>/dev/null || true; \
		echo "Release APK is unsigned — add android/keystore.properties to sign it."; \
	fi

android-test: build
	cd $(ANDROID_DIR) && ./gradlew :app:testDebugUnitTest -PskipWebBuild $(GRADLE_FLAGS)

android-install: android-debug
	$(ADB) install -r $(APK_OUT)
	-$(ADB) shell am start -n com.hdlopesrocha.webgource/com.hdlopesrocha.webgource.MainActivity

android-lint:
	cd $(ANDROID_DIR) && ./gradlew lintDebug -PskipWebBuild $(GRADLE_FLAGS)

android-clean:
	cd $(ANDROID_DIR) && ./gradlew clean $(GRADLE_FLAGS)

clean:
	rm -rf dist $(ANDROID_DIR)/app/build $(ANDROID_DIR)/build $(ANDROID_DIR)/.gradle

all: build android-debug
