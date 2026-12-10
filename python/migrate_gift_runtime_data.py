"""Consolida catálogo legado no SQLite e ícones no diretório canônico persistente.

Execute primeiro sem --apply para conferir a prévia. As fontes podem ser diretórios
do checkout (node/public/gift-images), backup e diretório runtime já existente.
"""
import argparse
import importlib
import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import gifts_catalog as catalog  # noqa: E402

IMAGE_EXTENSIONS = {".webp", ".png", ".jpg", ".jpeg", ".gif"}


def load_json(path, default):
    if not path.exists():
        return default
    with path.open("r", encoding="utf-8") as handle:
        return json.load(handle)


def load_node_runtime_paths():
    """Use the same dotenv values and path resolution as node/server.js."""
    node_dir = Path(__file__).resolve().parent.parent / "node"
    script = r'''require("dotenv").config();
const path = require("path");
const nodeDir = __dirname;
const dataDir = path.resolve(process.env.TIKPLAY_DATA_DIR || path.join(nodeDir, "data"));
process.stdout.write(JSON.stringify({
  DB_PATH: path.resolve(process.env.DB_PATH || path.join(nodeDir, "data.db")),
  TIKPLAY_DATA_DIR: dataDir,
  TIKPLAY_GIFT_IMAGES_DIR: path.resolve(process.env.TIKPLAY_GIFT_IMAGES_DIR || path.join(dataDir, "gift-images")),
}));'''
    result = subprocess.run(
        ["node", "-e", script], cwd=str(node_dir), check=True,
        capture_output=True, text=True,
    )
    runtime_paths = json.loads(result.stdout)
    # Match the running Node process, including relative paths resolved from node/.
    os.environ.update({key: str(value) for key, value in runtime_paths.items()})
    importlib.reload(catalog)
    return runtime_paths


def safe_filename(value):
    name = str(value or "").strip()
    if not name or Path(name).name != name or name in {".", ".."}:
        return ""
    return name


def mapped_icon_candidates(row, icon_map, source_by_name):
    candidates = []
    current_icon = safe_filename(row["icon_local"])
    if current_icon:
        candidates.append(current_icon)
    gift_id = str(row["id"] or "").casefold()
    if gift_id:
        mapped = icon_map.get(gift_id, "")
        if mapped:
            candidates.append(mapped)
        candidates.extend(name for name in source_by_name if Path(name).stem.casefold() == gift_id)
    mapped_name = icon_map.get(str(row["name"] or "").casefold(), "")
    if mapped_name:
        candidates.append(mapped_name)
    return list(dict.fromkeys(candidates))


def collect_sources(legacy_dir=None):
    root = Path(__file__).resolve().parent.parent
    candidates = [
        Path(catalog.GIFT_IMAGES_DIR),
        root / "node" / "public" / "gift-images",
    ]
    if legacy_dir:
        candidates.append(Path(legacy_dir).resolve() / "gift-images")
    # De-duplicate resolved paths without changing priority.
    result = []
    seen = set()
    for candidate in candidates:
        resolved = candidate.resolve()
        if resolved not in seen and resolved.is_dir():
            seen.add(resolved)
            result.append(resolved)
    return result


def migrate(legacy_dir=None, apply=False):
    legacy_root = Path(legacy_dir).resolve() if legacy_dir else None
    tags_path = (legacy_root / "gift-tags.json") if legacy_root else Path(catalog.SEED_GIFT_TAGS_PATH)
    map_path = (legacy_root / "gift-image-map.json") if legacy_root else Path(catalog.SEED_GIFT_IMAGE_MAP_PATH)
    tags = load_json(tags_path, [])
    image_map = load_json(map_path, {})
    if not isinstance(tags, list) or not isinstance(image_map, dict):
        raise ValueError("gift-tags.json deve ser lista e gift-image-map.json deve ser objeto")

    if apply:
        catalog.ensure_schema()
    elif not os.path.isfile(catalog.DB_PATH):
        raise FileNotFoundError(f"Banco existente não encontrado: {catalog.DB_PATH}")

    sources = collect_sources(legacy_root)
    target_images = Path(catalog.GIFT_IMAGES_DIR).resolve()
    source_by_name = {}
    for source_dir in sources:
        for image in source_dir.iterdir():
            if image.is_file() and image.suffix.lower() in IMAGE_EXTENSIONS:
                source_by_name.setdefault(image.name, image)

    icon_map = {}
    for name, filename in image_map.items():
        safe = safe_filename(filename)
        if safe:
            icon_map[str(name).strip().casefold()] = safe
            icon_map.setdefault(Path(safe).stem.casefold(), safe)

    prepared = []
    for item in tags:
        if not isinstance(item, dict):
            continue
        name = str(item.get("name") or "").strip()
        if not name:
            continue
        icon = icon_map.get(name.casefold(), "")
        prepared.append({
            "name": name,
            "diamond_count": max(0, int(item.get("diamond_count") or 0)),
            "icon_local": icon,
        })

    conn = catalog._conn()
    try:
        current = conn.execute("SELECT id,name,icon_local FROM gifts").fetchall()
    finally:
        conn.close()
    known_names = {catalog.norm(row["name"]) for row in current if row["name"]}
    missing = []
    seen_names = set(known_names)
    for item in prepared:
        key = catalog.norm(item["name"])
        if key not in seen_names:
            seen_names.add(key)
            missing.append(item)

    to_copy = [name for name in source_by_name if not (target_images / name).exists()]
    missing_icons = sum(
        1 for row in current
        if not (row["icon_local"] and (target_images / safe_filename(row["icon_local"])).is_file())
        and not any(filename in source_by_name or (target_images / filename).is_file()
                    for filename in mapped_icon_candidates(row, icon_map, source_by_name))
    )
    print(f"Banco: {catalog.DB_PATH}")
    print(f"Diretório canônico: {target_images}")
    print("Fontes encontradas: " + (", ".join(str(path) for path in sources) or "nenhuma"))
    print(f"Presentes legados lidos: {len(prepared)}; novos para importar: {len(missing)}")
    print(f"Ícones encontrados: {len(source_by_name)}; novos para consolidar: {len(to_copy)}")
    print(f"Presentes atuais sem ícone local recuperável: {missing_icons}")
    if not apply:
        print("Prévia somente leitura. Revise os números; use --apply para consolidar.")
        return {"inserted": 0, "copied": 0, "updated_icons": 0, "dry_run": True}

    target_images.mkdir(parents=True, exist_ok=True)
    copied = 0
    for name in to_copy:
        source = source_by_name[name]
        destination = target_images / name
        if destination.exists():
            continue
        shutil.copy2(source, destination)
        copied += 1

    conn = catalog._conn()
    try:
        conn.execute("BEGIN IMMEDIATE")
        now = catalog.now_ts()
        inserted = 0
        for item in missing:
            icon = item["icon_local"] if item["icon_local"] and (target_images / item["icon_local"]).is_file() else ""
            conn.execute(
                "INSERT INTO gifts(id,name,diamond_count,icon_local,status,first_seen,last_seen) VALUES(NULL,?,?,?,'active',?,?)",
                (item["name"], item["diamond_count"], icon, now, now),
            )
            inserted += 1

        updated_icons = 0
        for row in current:
            if row["icon_local"] and (target_images / safe_filename(row["icon_local"])).is_file():
                continue
            candidate = next((filename for filename in mapped_icon_candidates(row, icon_map, source_by_name)
                              if (target_images / filename).is_file()), "")
            if not candidate or not (target_images / candidate).is_file():
                continue
            conn.execute("UPDATE gifts SET icon_local=? WHERE gid=(SELECT gid FROM gifts WHERE id=? LIMIT 1)", (candidate, row["id"])) if row["id"] else conn.execute(
                "UPDATE gifts SET icon_local=? WHERE gid=(SELECT gid FROM gifts WHERE name=? AND (icon_local='' OR icon_local IS NULL) ORDER BY diamond_count,gid LIMIT 1)",
                (candidate, row["name"]),
            )
            updated_icons += conn.execute("SELECT changes()").fetchone()[0]
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()

    print(f"Consolidação concluída: {inserted} presentes inseridos; {copied} ícones copiados; {updated_icons} referências de ícone atualizadas.")
    return {"inserted": inserted, "copied": copied, "updated_icons": updated_icons, "dry_run": False}


def main():
    parser = argparse.ArgumentParser(description="Consolida os ícones de presentes em um diretório persistente canônico.")
    parser.add_argument("--legacy-dir", help="Backup anterior com gift-tags.json, gift-image-map.json e gift-images/")
    parser.add_argument("--apply", action="store_true", help="Aplica a consolidação; sem esta opção só mostra a prévia")
    args = parser.parse_args()
    try:
        runtime_paths = load_node_runtime_paths()
        print(f"Configuração Node carregada de node/.env; DB: {runtime_paths['DB_PATH']}")
        print(f"Diretório de ícones ativo do Node: {runtime_paths['TIKPLAY_GIFT_IMAGES_DIR']}")
        migrate(args.legacy_dir, apply=args.apply)
    except Exception as error:
        print(f"Migração interrompida ({type(error).__name__}); fontes mantidas intactas.", file=sys.stderr)
        raise SystemExit(1)


if __name__ == "__main__":
    main()
