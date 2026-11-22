using System.Diagnostics;
using System.Globalization;
using System.Reflection;
using System.Security.Cryptography;
using System.Text.Json;

namespace Cage.Windows;

internal sealed class AppUpdater : IDisposable
{
    public static string Version => typeof(AppUpdater).Assembly.GetCustomAttribute<AssemblyInformationalVersionAttribute>()?.InformationalVersion ?? "development";
    public static string Root => Path.Combine(Backend.Root, "updates");
    private readonly Action<Dictionary<string, object?>> changed;
    private readonly Action quit, reconnect;
    private readonly Dictionary<string, object?> state = new() { ["phase"] = "idle", ["currentVersion"] = Version, ["message"] = "" };
    private CancellationTokenSource? cancellation;
    private InstallPlan? prepared;
    private bool committed;

    public AppUpdater(Action<Dictionary<string, object?>> changed, Action quit, Action reconnect)
    {
        this.changed = changed; this.quit = quit; this.reconnect = reconnect;
        try
        {
            var result = Path.Combine(Root, "last-result.json");
            if (File.Exists(result) && new FileInfo(result).Length <= 16384)
            {
                var value = JsonDocument.Parse(File.ReadAllText(result)).RootElement;
                state["message"] = value.Text("message");
                if (value.TryGetProperty("success", out var success) && !success.GetBoolean()) { state["phase"] = "failed"; state["retryable"] = true; }
            }
        }
        catch (Exception e) when (e is IOException or JsonException or UnauthorizedAccessException) { }
    }

    public Dictionary<string, object?> Handle(string operation)
    {
        if (Backend.Locklane)
        {
            if (state["phase"] as string != "manual")
                Change("manual", "Эта сборка обновляется вместе с LOCKLANE.");
            return state;
        }
        if (Backend.ClientOnly)
        {
            if (state["phase"] as string != "manual" || operation != "status")
                Change("manual", "Легкие клиенты используют независимые обновления, конфигурация подключения сохраняется, а работы в облаке не затронуты.");
            return new(state);
        }
        if (operation is "check" or "install" &&
            DateTimeOffset.TryParse(state.GetValueOrDefault("retryAt") as string, CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal, out var retryAt) && retryAt > DateTimeOffset.UtcNow)
            return new(state);
        switch (operation)
        {
            case "status": break;
            case "check": if (cancellation == null && prepared == null) _ = Run(true); break;
            case "install": if (cancellation == null) _ = prepared != null ? Install() : Run(false); break;
            case "cancel": if (!committed && state["phase"] as string != "installing") cancellation?.Cancel(); break;
            default: throw new InvalidDataException("Обновление операций не действует");
        }
        return new(state);
    }

    private void Change(string phase, string message, bool retryable = false, string retryAt = "")
    {
        state["phase"] = phase; state["message"] = message; state["retryable"] = retryable; state["retryAt"] = retryAt; changed(new(state));
    }

    public void MarkReady()
    {
        if (!Guid.TryParse(Environment.GetEnvironmentVariable("CAGE_UPDATE_CONFIRMATION"), out var token)) return;
        Directory.CreateDirectory(Root); UpdatePolicy.PlainPath(Root);
        File.WriteAllText(Path.Combine(Root, "launch-" + token + ".json"), JsonSerializer.Serialize(new { version = Version }));
        Change("current", "Cage обновлен на " + Version);
        Environment.SetEnvironmentVariable("CAGE_UPDATE_CONFIRMATION", null);
    }

    private async Task Run(bool checkOnly)
    {
        // The backend reports progress at least once per retry. Bound its silence
        // rather than the transfer, so a slow connection can still finish.
        var silence = TimeSpan.FromMinutes(10);
        cancellation = new CancellationTokenSource(silence);
        var token = cancellation.Token;
        Change("checking", "Проверяю обновления и отдаю предпочтение хостинговому сети");
        string? archive = null;
        string retryAt = "";
        using var process = new Process { StartInfo = Backend.StartInfo(Backend.Executable, "app-update", checkOnly ? "check" : "download") };
        var started = false;
        try
        {
            if (!process.Start()) throw new IOException("Не удалось запустить проверку обновления");
            started = true;
            using var abort = token.Register(() => { try { if (!process.HasExited) process.Kill(); } catch (InvalidOperationException) { } });
            var errors = Backend.Drain(process.StandardError, token);
            JsonElement last = default;
            while (await process.StandardOutput.ReadLineAsync(token) is { } line)
            {
                if (line.Length > 65536) throw new IOException("Отношения с обновлениями превышают допустимые размеры");
                cancellation.CancelAfter(silence);
                last = JsonDocument.Parse(line).RootElement.Clone();
                retryAt = last.Text("retryAt");
                foreach (var property in last.EnumerateObject())
                    if (property.Name is not ("archivePath" or "sha256")) state[property.Name] = property.Value.ValueKind switch {
                        JsonValueKind.String => property.Value.GetString(),
                        JsonValueKind.True => true, JsonValueKind.False => false,
                        JsonValueKind.Number => property.Value.GetInt64(),
                        _ => property.Value.Clone(),
                    };
                changed(new(state));
            }
            await process.WaitForExitAsync(token); await errors;
            if (process.ExitCode != 0) throw new IOException(last.ValueKind == JsonValueKind.Object && last.Text("message") is { Length: > 0 } error ? error : "Запрос на обновление не завершен");
            if (checkOnly || last.Text("phase") != "downloaded") return;
            archive = UpdatePolicy.DownloadPath(last.Text("archivePath"), Root);
            var version = last.Text("latestVersion"); var digest = last.Text("sha256");
            if (!UpdatePolicy.IsNewer(version, Version)) throw new IOException("Версия установки недействительна или не выше текущей версии");
            cancellation.CancelAfter(TimeSpan.FromMinutes(25));
            Change("verifying", "Проверяется подпись и инсталляционный пакет Windows");
            var publisher = await Task.Run(() => Authenticode.Publisher(Environment.ProcessPath!), token);
            await Task.Run(() => UpdateInstaller.VerifyArchive(archive, digest, version, publisher), token);
            token.ThrowIfCancellationRequested();
            prepared = new InstallPlan(archive, digest, version, publisher,
                AppContext.BaseDirectory.TrimEnd(Path.DirectorySeparatorChar), Environment.ProcessId,
                Process.GetCurrentProcess().StartTime.ToUniversalTime().Ticks, Guid.NewGuid().ToString());
            archive = null;
            Change("ready", "Обновление загружено и подтверждено для установки и запуска", true);
        }
        catch (OperationCanceledException) { Change("failed", "Обновление приостановлено, попытайтесь позже", true); }
        catch (Exception error) { Change("failed", error.Message, true, retryAt); }
        finally
        {
            if (started && !process.HasExited) process.Kill();
            if (archive != null) { try { Directory.Delete(Path.GetDirectoryName(archive)!, true); } catch (IOException) { } }
            cancellation.Dispose(); cancellation = null;
        }
        if (prepared != null) await Install();
    }

    private async Task Install()
    {
        if (prepared == null) return;
        cancellation = new CancellationTokenSource(TimeSpan.FromMinutes(5));
        var token = cancellation.Token;
        Process? helper = null;
        var helperPath = Path.Combine(Root, "helper-" + Guid.NewGuid() + ".exe");
        Change("installing", "Подготовится к установке обновления");
        try
        {
            // Validate the destination before stopping a running environment.
            UpdatePolicy.PlainPath(prepared.Target);
            Directory.CreateDirectory(Root); UpdatePolicy.PlainPath(Root);
            File.Copy(Environment.ProcessPath!, helperPath);
            await Task.Run(() => Authenticode.SamePublisher(helperPath, prepared.Publisher), token);
            var start = Backend.StartInfo(helperPath, "--install-update");
            // A live process's working directory cannot be renamed on Windows.
            // The helper outlives this App and must not retain its install path.
            start.WorkingDirectory = Root;
            start.RedirectStandardInput = true;
            helper = new Process { StartInfo = start };
            if (!helper.Start()) throw new IOException("Не удается запустить безопасную установку");
            await helper.StandardInput.WriteLineAsync(JsonSerializer.Serialize(prepared));
            await helper.StandardInput.FlushAsync(token);
            var ready = await helper.StandardOutput.ReadLineAsync(token);
            if (ready != "READY") throw new IOException("Инсталляционная программа готовится к провалу, первоначальное приложение сохранилось");
            var (exit, data) = await Backend.Json(["prepare-update", "--json"], token);
            if (data.Text("status") == "stop_required")
            {
                (exit, data) = await Backend.Json(["prepare-update", "--json", "--stop"], token);
            }
            if (exit != 0 || data.Text("status") != "prepared") throw new IOException(data.Text("message") is { Length: > 0 } detail ? detail : "Окружающая среда не может безопасно остановиться");
            if (helper.HasExited) throw new IOException("Установка вышла, первоначальные приложения сохранились");
            await helper.StandardInput.WriteLineAsync("COMMIT"); await helper.StandardInput.FlushAsync(token);
            helper.StandardInput.Close(); committed = true;
            Change("installing", "Cage устанавливается и запускается снова"); quit();
        }
        catch (Exception error) { Change("failed", error is OperationCanceledException ? "Инсталляция готова, первоначальное приложение сохранилось" : error.Message, true); reconnect(); }
        finally
        {
            if (!committed && helper != null)
            {
                helper.StandardInput.Close();
                try { await helper.WaitForExitAsync().WaitAsync(TimeSpan.FromSeconds(5)); }
                catch (TimeoutException) { if (!helper.HasExited) helper.Kill(); }
            }
            helper?.Dispose();
            if (!committed) { try { File.Delete(helperPath); } catch (IOException) { } }
            cancellation?.Dispose(); cancellation = null;
        }
    }

    public void Dispose() { if (!committed) cancellation?.Cancel(); }
}

internal sealed record InstallPlan(string Archive, string Digest, string Version, string Publisher,
    string Target, int ParentPid, long ParentStartTicks, string Confirmation);
