"""Access and engagement filters mixed into GameSession. The host contract is:
- ``settings`` (dict) and ``username`` (str) are supplied by the host; ``current_room_id`` is optional.
- ``_live_access_evidence`` (dict) and ``_follower_probe_logged`` (set) are initialized lazily so partially constructed hosts work.
- The host implements ``_stable_uid(user, meta)`` and ``_log_event(...)``.
"""

class SessionAccessMixin:
    @staticmethod
    def _is_follower(meta) -> bool:
        if not meta:
            return False
        status = meta.get("follow_status")
        if status is not None:
            try:
                if int(status) in (1, 2):  # segue o streamer; 2 = follow mútuo
                    return True
            except (TypeError, ValueError):
                pass
        if meta.get("is_following") is True:
            return True
        try:
            if int(meta.get("follow_role") or 0) >= 1:
                return True
        except (TypeError, ValueError):
            pass
        if meta.get("is_follower") is not None:
            return meta.get("is_follower") is True
        if status is not None:
            return False
        return False

    @staticmethod
    def _is_heartme(meta) -> bool:
        if not meta:
            return False
        active = meta.get("is_heart_me_active")
        if active is not None:
            return active is True
        status = str(meta.get("fan_club_status") or "").strip().lower()
        if status:
            return status == "active"
        return False

    def _access_identity(self, user, meta):
        identity = str(self._stable_uid(user, meta) or "").strip()
        return identity.casefold() if identity else ""

    def _access_identity_aliases(self, user, meta):
        aliases = {identity for identity in (self._access_identity(user, meta),) if identity}
        username = str(user or "").strip().lstrip("@").casefold()
        if username:
            aliases.add("username:" + username)
        return aliases

    def _remember_access_evidence(self, user, meta):
        if not isinstance(meta, dict):
            return
        if not isinstance(getattr(self, "_live_access_evidence", None), dict):
            self._live_access_evidence = {}
        identities = self._access_identity_aliases(user, meta)
        if not identities:
            return
        evidence = set()
        if self._is_follower(meta):
            evidence.add("apenas_seguidores")
        if self._is_heartme(meta):
            evidence.add("apenas_heart_me")
        for identity in identities:
            self._live_access_evidence.setdefault(identity, set()).update(evidence)

    def _log_follower_probe(self, user, meta, source, remembered, allowed, reason):
        """Registra campos de seguidor apenas para a conta investigada, sem chat bruto."""
        username = str(user or "").strip().lstrip("@").casefold()
        if username != "iampeu" or not self.settings.get("apenas_seguidores"):
            return
        meta = meta if isinstance(meta, dict) else {}
        details = {
            "username": username,
            "source": str(source or "unknown"),
            "room_id": str(getattr(self, "current_room_id", None) or ""),
            "follow_info_present": meta.get("follow_info_present"),
            "follow_info_follow_status": meta.get("follow_info_follow_status"),
            "follow_status_top_level": meta.get("follow_status_top_level"),
            "follow_status_normalized": meta.get("follow_status"),
            "is_following": meta.get("is_following"),
            "is_follower": meta.get("is_follower"),
            "follow_role": meta.get("follow_role"),
            "cached_follower_evidence": bool(remembered),
            "allowed": bool(allowed),
            "reason": str(reason or ""),
        }
        signature = (details["username"], details["source"], details["room_id"],
                     details["follow_info_present"], details["follow_info_follow_status"],
                     details["follow_status_top_level"], details["follow_status_normalized"],
                     details["is_following"], details["is_follower"], details["follow_role"],
                     details["cached_follower_evidence"], details["allowed"], details["reason"])
        if not isinstance(getattr(self, "_follower_probe_logged", None), set):
            self._follower_probe_logged = set()
        if signature in self._follower_probe_logged:
            return
        if len(self._follower_probe_logged) >= 64:
            self._follower_probe_logged.clear()
        self._follower_probe_logged.add(signature)
        self._log_event(
            "diagnostic", "debug", "access.follower_probe",
            "Diagnóstico temporário dos campos de seguidor recebidos.",
            code="FOLLOW_STATUS_PROBE", details=details,
        )

    def _check_access(self, meta, user=None, source="unknown") -> tuple:
        """Aplica os filtros de engajamento configurados.

        Retorna (permitido: bool, motivo: str).
        Sem filtros ativos => sempre permite.
        Com filtro ativo e dado ausente/indeterminado => bloqueia (fail-closed).
        """
        if not isinstance(getattr(self, "_live_access_evidence", None), dict):
            self._live_access_evidence = {}
        self._remember_access_evidence(user, meta)
        identities = self._access_identity_aliases(user, meta)
        remembered = set().union(*(self._live_access_evidence.get(identity, set()) for identity in identities)) if identities else set()
        active = [f for f in ("apenas_seguidores", "apenas_heart_me") if self.settings.get(f)]
        if not active:
            return (True, "")
        if not meta and not remembered:
            self._log_follower_probe(user, meta, source, "apenas_seguidores" in remembered, False, "sem_dados")
            return (False, "sem_dados")
        checks = []
        for flag in active:
            label = "seguidor" if flag == "apenas_seguidores" else "heart-me"
            current = self._is_follower(meta) if flag == "apenas_seguidores" else self._is_heartme(meta)
            ok = current or flag in remembered
            if not ok:
                self._log_follower_probe(user, meta, source, flag in remembered, False, f"nao_{label}")
                return (False, f"nao_{label}")
            checks.append(label)
        reason = ",".join(checks)
        self._log_follower_probe(user, meta, source, "apenas_seguidores" in remembered, True, reason)
        return (True, reason)

    def _is_streamer_comment(self, user) -> bool:
        comment_username = str(user or "").strip().lstrip("@").casefold()
        streamer_username = str(self.username or "").strip().lstrip("@").casefold()
        return bool(comment_username and streamer_username and comment_username == streamer_username)
