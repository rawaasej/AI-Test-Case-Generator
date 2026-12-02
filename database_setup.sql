-- ============================================================================
-- Script de création de la base de données pour Test Case Generator
-- A exécuter une seule fois (via phpMyAdmin ou la console MySQL de WAMP)
-- ============================================================================

CREATE DATABASE IF NOT EXISTS testcase_validator
  CHARACTER SET utf8mb4
  COLLATE utf8mb4_unicode_ci;

USE testcase_validator;

CREATE TABLE IF NOT EXISTS history (
  id        VARCHAR(50)  NOT NULL PRIMARY KEY,
  date      DATETIME     NOT NULL,
  file_name VARCHAR(255) NOT NULL,
  scenarios LONGTEXT     NOT NULL,   -- JSON: liste des scénarios générés
  filenames LONGTEXT     NOT NULL    -- JSON: liste des noms de fichiers .yaml
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
