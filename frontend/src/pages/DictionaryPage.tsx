import React, { useState, useRef, useEffect, useCallback, useMemo } from "react";
import { flushSync } from "react-dom";
import {
  Container,
  Typography,
  Box,
  Button,
  TextField,
  Paper,
  Stack,
  Alert,
  Snackbar,
  ToggleButton,
  ToggleButtonGroup,
  CircularProgress,
} from "@mui/material";
import { BinarySearchTree } from "../utils/bst/BST";
import { RedBlackTree } from "../utils/bst/RedBlackTree";
import TreeVisualizer from "../components/Dictionary/TreeVisualizer";
import {
  getAllCachedSongs,
  addManualSong,
} from "../services/spotifyService";
import { errorMessage } from "../services/apiClient";
import { useAuth } from "../context/AuthContext";

interface LibrarySong {
  _id: string;
  trackName: string;
  artistName: string;
  /** Server-computed, so the count can be shown without shipping the text. */
  hasLyrics?: boolean;
  /** Present only in the lazily-fetched second request. */
  plainLyrics?: string | null;
  isManual?: boolean;
}

const DictionaryPage: React.FC = () => {
  const { user } = useAuth();

  // --- DATA STRUCTURES ---
  const bstRef = useRef(new BinarySearchTree());
  const rbtRef = useRef(new RedBlackTree());

  // --- STATE ---
  const [version, setVersion] = useState(0);
  const [viewMode, setViewMode] = useState<"BST" | "RBT">("BST");

  // NEW: Tree Build Mode (Title vs Artist)
  const [buildMode, setBuildMode] = useState<"TITLE" | "ARTIST">("TITLE");

  const [songName, setSongName] = useState("");
  const [artistName, setArtistName] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [deleteQuery, setDeleteQuery] = useState("");

  const [alertMsg, setAlertMsg] = useState<string | null>(null);
  const [alertType, setAlertType] = useState<
    "success" | "error" | "info" | "warning"
  >("info");
  const [highlightKeys, setHighlightKeys] = useState<string[]>([]);
  const [librarySongs, setLibrarySongs] = useState<LibrarySong[]>([]);

  // --- ANIMATION STATE ---
  const [isAnimating, setIsAnimating] = useState(false);
  const animationTimeoutRef = useRef<NodeJS.Timeout | null>(null);

  // --- LAZY LYRICS ---
  // Held in a ref rather than state: fetching the bodies must not re-render the
  // page or rebuild the tree, and the cache survives for the component's life so
  // a second click on the Algorithms Lab costs nothing.
  const lyricsCacheRef = useRef<LibrarySong[] | null>(null);
  const [isLoadingLyrics, setIsLoadingLyrics] = useState(false);

  const refresh = () => setVersion((v) => v + 1);

  const countTreeNodes = useCallback((node: any): number => {
    if (!node) return 0;
    return 1 + countTreeNodes(node.left) + countTreeNodes(node.right);
  }, []);

  const buildLibraryTree = useCallback(
    (songs: LibrarySong[]) => {
      bstRef.current = new BinarySearchTree();
      rbtRef.current = new RedBlackTree();

      songs.forEach((song) => {
        const key = buildMode === "TITLE" ? song.trackName : song.artistName;
        if (!key) return;
        bstRef.current.insert(key, "GREEN");
        rbtRef.current.insert(key);
      });
    },
    [buildMode],
  );

  const tokenizeLyrics = (songs: LibrarySong[], sorted: boolean) => {
    const words = songs
      .flatMap((song) =>
        (song.plainLyrics || "")
          .replace(/[.,/#!$%^&*;:{}=\-_`~()]/g, " ")
          .toLowerCase()
          .split(/\s+/)
          .filter((word) => word.length > 0),
      );

    if (sorted) {
      words.sort();
    }

    return words;
  };

  // --- CLEANUP ANIMATION TIMEOUTS ON UNMOUNT ---
  useEffect(() => {
    return () => {
      if (animationTimeoutRef.current) {
        clearTimeout(animationTimeoutRef.current);
      }
    };
  }, []);

  // --- ANIMATE INSERTION PATH ---
  const animateInsertionPath = async (keyToInsert: string) => {
    setIsAnimating(true);
    const tree = viewMode === "BST" ? bstRef.current : rbtRef.current;
    const path = tree.getInsertionPath(keyToInsert);

    // Wait for tree to render before starting animation
    await new Promise((resolve) => {
      animationTimeoutRef.current = setTimeout(resolve, 300);
    });

    // Accumulate path nodes - keep all visited nodes highlighted
    const accumulatedPath: string[] = [];
    for (let i = 0; i < path.length; i++) {
      accumulatedPath.push(path[i].key);
      // Force synchronous render to ensure each step is visible
      flushSync(() => {
        setHighlightKeys([...accumulatedPath]);
      });
      // Wait to see the highlight before moving to next node
      await new Promise((resolve) => {
        animationTimeoutRef.current = setTimeout(resolve, 800); // 800ms per node
      });
    }

    // Final highlight: show the newly inserted node in blue
    accumulatedPath.push(keyToInsert);
    flushSync(() => {
      setHighlightKeys([...accumulatedPath]);
    });

    // Keep final state visible for 1 second
    await new Promise((resolve) => {
      animationTimeoutRef.current = setTimeout(resolve, 1000);
    });

    setIsAnimating(false);
  };

  // --- 1. LOAD DATABASE (once) ---
  // Fetched on mount only. This effect used to also depend on `buildMode`, so
  // toggling between Title and Artist re-downloaded the entire lyrics corpus to
  // produce a tree from data already sitting in state.
  useEffect(() => {
    let cancelled = false;

    const loadDatabase = async () => {
      try {
        // Names only — the tree reads `trackName` and `artistName` and nothing
        // else. Lyric bodies are fetched on demand by `ensureLyricsLoaded`.
        const res = (await getAllCachedSongs(false)) as any;
        if (cancelled) return;

        const songs = (res.data || []) as LibrarySong[];
        setLibrarySongs(songs);
        setAlertMsg(`Loaded ${songs.length} songs from the library.`);
        setAlertType("success");
      } catch (e) {
        if (cancelled) return;
        setAlertMsg("Could not load the song library.");
        setAlertType("error");
      }
    };

    void loadDatabase();
    return () => {
      cancelled = true;
    };
  }, []);

  // --- 1b. REBUILD TREES when the data or the chosen key changes ---
  // Purely local work over data already in memory — no network involved.
  useEffect(() => {
    if (librarySongs.length === 0) return;
    buildLibraryTree(librarySongs);
    refresh();
  }, [librarySongs, buildLibraryTree]);

  // --- 2. INSERT ---
  const handleInsert = async () => {
    if (!user) {
      setAlertMsg("Log in to save songs to the shared library.");
      setAlertType("info");
      return;
    }

    if (!songName || !artistName) return;
    if (isAnimating) return; // Prevent multiple inserts during animation

    const keyToInsert = buildMode === "TITLE" ? songName : artistName;

    if (bstRef.current.search(keyToInsert)) {
      setAlertMsg(`Note: "${keyToInsert}" already exists in the tree.`);
      setAlertType("info");
      return;
    }

    try {
      await addManualSong(songName, artistName);
      bstRef.current.insert(keyToInsert, "BLUE");
      rbtRef.current.insert(keyToInsert);
      setAlertMsg(`Saved "${songName}" by "${artistName}"`);
      setAlertType("success");
      setSongName("");
      setArtistName("");
      refresh();

      // Animate the insertion path
      await animateInsertionPath(keyToInsert);
    } catch (err) {
      setAlertMsg(errorMessage(err, "Could not save that song."));
      setAlertType("error");
      setIsAnimating(false);
    }
  };

  // --- 3. DELETE ---
  const handleDelete = () => {
    if (!deleteQuery) return;
    const tree = viewMode === "BST" ? bstRef.current : rbtRef.current;
    const nodeToDelete = tree.search(deleteQuery);

    if (nodeToDelete) {
      tree.delete(nodeToDelete);
      setAlertMsg(`Deleted "${deleteQuery}" from the tree.`);
      setAlertType("warning");
      setDeleteQuery("");
      setHighlightKeys([]);
      refresh();
    } else {
      setAlertMsg(`Could not find "${deleteQuery}" to delete.`);
      setAlertType("error");
    }
  };

  // --- 4. LOAD CACHED LYRICS FROM DB (lazily) ---
  /**
   * Fetches the lyric bodies, once, on first use.
   *
   * Only the two Algorithms Lab buttons tokenize lyric text, and the text is
   * roughly 90% of the catalogue response — so requesting it on mount made
   * every visitor to this public page download a quarter-megabyte most of them
   * never touch. The names needed to draw the tree arrive without it.
   */
  const ensureLyricsLoaded = useCallback(async (): Promise<LibrarySong[]> => {
    if (lyricsCacheRef.current) return lyricsCacheRef.current;

    setIsLoadingLyrics(true);
    try {
      const res = (await getAllCachedSongs(true)) as any;
      const songs = (res.data || []) as LibrarySong[];
      lyricsCacheRef.current = songs;
      return songs;
    } finally {
      setIsLoadingLyrics(false);
    }
  }, []);

  const loadLyricsFromDatabase = async (sorted: boolean) => {
    if (librarySongs.length === 0) {
      setAlertMsg("No cached songs found in the lyrics collection.");
      setAlertType("info");
      return;
    }

    let withLyrics: LibrarySong[];
    try {
      withLyrics = await ensureLyricsLoaded();
    } catch (err) {
      setAlertMsg(errorMessage(err, "Could not load lyrics from the database."));
      setAlertType("error");
      return;
    }

    const words = tokenizeLyrics(withLyrics, sorted);
    if (words.length === 0) {
      setAlertMsg("No cached plain lyrics found in the database yet.");
      setAlertType("info");
      return;
    }

    bstRef.current = new BinarySearchTree();
    rbtRef.current = new RedBlackTree();

    const limit = sorted ? 60 : 100;
    words.slice(0, limit).forEach((word) => {
      bstRef.current.insert(word, "GREEN");
      rbtRef.current.insert(word);
    });

    refresh();
    setAlertMsg(
      `Loaded ${Math.min(words.length, limit)} cached lyric words from the database.`,
    );
    setAlertType("success");
  };

  // --- 5. SEARCH WITH PATH ANIMATION ---
  const animateSearchPath = async (searchKey: string) => {
    setIsAnimating(true);
    const tree = viewMode === "BST" ? bstRef.current : rbtRef.current;
    const path = tree.getSearchPath(searchKey);

    // Wait for tree to render before starting animation
    await new Promise((resolve) => {
      animationTimeoutRef.current = setTimeout(resolve, 300);
    });

    // Accumulate path nodes - keep all visited nodes highlighted
    const accumulatedPath: string[] = [];
    for (let i = 0; i < path.length; i++) {
      accumulatedPath.push(path[i].key);
      // Force synchronous render to ensure each step is visible
      flushSync(() => {
        setHighlightKeys([...accumulatedPath]);
      });
      // Wait to see the highlight before moving to next node
      await new Promise((resolve) => {
        animationTimeoutRef.current = setTimeout(resolve, 800); // 800ms per node
      });
    }

    setIsAnimating(false);
  };

  const handleSearch = () => {
    if (!searchQuery) {
      setHighlightKeys([]);
      return;
    }
    const tree = viewMode === "BST" ? bstRef.current : rbtRef.current;
    const results = tree.findAll(searchQuery);
    if (results.length > 0) {
      setAlertMsg(`Found ${results.length} matches`);
      setAlertType("success");
      animateSearchPath(searchQuery);
    } else {
      setAlertMsg(`"${searchQuery}" not found.`);
      setAlertType("info");
      setHighlightKeys([]);
    }
  };

  const currentTree = viewMode === "BST" ? bstRef.current : rbtRef.current;
  const height = currentTree.getHeight();
  const uniqueTitleCount = useMemo(
    () =>
      new Set(
        librarySongs
          .map((song) => song.trackName?.trim().toLowerCase())
          .filter(Boolean),
      ).size,
    [librarySongs],
  );
  const uniqueArtistCount = useMemo(
    () =>
      new Set(
        librarySongs
          .map((song) => song.artistName?.trim().toLowerCase())
          .filter(Boolean),
      ).size,
    [librarySongs],
  );
  const lyricsDocumentCount = librarySongs.length;
  // Uses the server-computed flag, so this count no longer requires the lyric
  // text to be present in the response.
  const songsWithCachedLyrics = useMemo(
    () => librarySongs.filter((song) => song.hasLyrics).length,
    [librarySongs],
  );
  const renderedNodeCount = countTreeNodes(currentTree.root);
  const uniqueKeyCount =
    buildMode === "TITLE" ? uniqueTitleCount : uniqueArtistCount;

  return (
    <Container maxWidth="xl" sx={{ mt: 4, pb: 10 }}>
      <Typography variant="h4" fontWeight="bold" gutterBottom>
        Song Library Tree
      </Typography>
      <Typography color="gray" sx={{ mb: 4 }}>
        Visualizing the lyrics collection in MongoDB. Green = Saved | Blue = Just Added
      </Typography>
      <Stack
        direction={{ xs: "column", sm: "row" }}
        spacing={2}
        sx={{ mb: 3, flexWrap: "wrap" }}
      >
        <Paper sx={{ p: 2, minWidth: 180, bgcolor: "#181818" }}>
          <Typography variant="caption" color="gray">
            Lyrics Documents
          </Typography>
          <Typography variant="h5" fontWeight={700}>
            {lyricsDocumentCount}
          </Typography>
        </Paper>
        <Paper sx={{ p: 2, minWidth: 180, bgcolor: "#181818" }}>
          <Typography variant="caption" color="gray">
            Unique {buildMode === "TITLE" ? "Titles" : "Artists"}
          </Typography>
          <Typography variant="h5" fontWeight={700}>
            {uniqueKeyCount}
          </Typography>
        </Paper>
        <Paper sx={{ p: 2, minWidth: 180, bgcolor: "#181818" }}>
          <Typography variant="caption" color="gray">
            Rendered Tree Nodes
          </Typography>
          <Typography variant="h5" fontWeight={700}>
            {renderedNodeCount}
          </Typography>
        </Paper>
        <Paper sx={{ p: 2, minWidth: 180, bgcolor: "#181818" }}>
          <Typography variant="caption" color="gray">
            Docs With Cached Lyrics
          </Typography>
          <Typography variant="h5" fontWeight={700}>
            {songsWithCachedLyrics}
          </Typography>
        </Paper>
      </Stack>
      {!user && (
        <Alert severity="info" sx={{ mb: 3 }}>
          Public mode: you can explore the song tree and cached lyrics from the
          database. Log in to save songs to the shared library.
        </Alert>
      )}

      <Snackbar
        open={!!alertMsg}
        autoHideDuration={4000}
        onClose={() => setAlertMsg(null)}
        anchorOrigin={{ vertical: "top", horizontal: "center" }}
      >
        <Alert
          severity={alertType}
          variant="filled"
          onClose={() => setAlertMsg(null)}
        >
          {alertMsg}
        </Alert>
      </Snackbar>

      <Stack direction={{ xs: "column", md: "row" }} spacing={4}>
        {/* LEFT CONTROLS */}
        <Stack spacing={3} sx={{ minWidth: 320 }}>
          {/* Build Mode */}
          <Paper sx={{ p: 3, bgcolor: "#181818" }}>
            <Typography variant="h6" fontWeight="bold" gutterBottom>
              Build Tree By
            </Typography>
            <ToggleButtonGroup
              value={buildMode}
              exclusive
              onChange={(e, val) => val && setBuildMode(val)}
              fullWidth
              sx={{
                bgcolor: "#282828",
                borderRadius: "50px", // Round container
                p: "4px", // Padding for "floating" look
                border: "1px solid #333",
              }}
            >
              <ToggleButton
                value="TITLE"
                sx={{
                  borderRadius: "50px !important", // Force round
                  border: "none",
                  textTransform: "none",
                  fontWeight: "bold",
                  color: "gray",
                  "&.Mui-selected": {
                    color: "black",
                    bgcolor: "#1DB954",
                    "&:hover": { bgcolor: "#1ed760" },
                  },
                }}
              >
                Song Title
              </ToggleButton>
              <ToggleButton
                value="ARTIST"
                sx={{
                  borderRadius: "50px !important",
                  border: "none",
                  textTransform: "none",
                  fontWeight: "bold",
                  color: "gray",
                  "&.Mui-selected": {
                    color: "black",
                    bgcolor: "#1DB954",
                    "&:hover": { bgcolor: "#1ed760" },
                  },
                }}
              >
                Artist Name
              </ToggleButton>
            </ToggleButtonGroup>
          </Paper>

          {/* Insert */}
          <Paper sx={{ p: 3, bgcolor: "#181818" }}>
            <Typography variant="h6" fontWeight="bold" gutterBottom>
              Add User Song
            </Typography>
            <Stack spacing={2}>
              <TextField
                label="Song Name"
                variant="outlined"
                size="small"
                value={songName}
                onChange={(e) => setSongName(e.target.value)}
                sx={{ bgcolor: "#222" }}
              />
              <TextField
                label="Artist Name"
                variant="outlined"
                size="small"
                value={artistName}
                onChange={(e) => setArtistName(e.target.value)}
                sx={{ bgcolor: "#222" }}
              />
              <Button variant="contained" color="info" onClick={handleInsert}>
                Save & Insert (Blue)
              </Button>
            </Stack>
          </Paper>

          {/* Search & Delete */}
          <Paper sx={{ p: 3, bgcolor: "#181818" }}>
            <Typography variant="h6" fontWeight="bold" gutterBottom>
              Manage Tree
            </Typography>
            <Stack spacing={2}>
              <Box>
                <Typography variant="caption" color="gray">
                  SEARCH
                </Typography>
                <Stack direction="row" spacing={1}>
                  <TextField
                    label={buildMode === "TITLE" ? "Song Title" : "Artist Name"}
                    variant="outlined"
                    size="small"
                    fullWidth
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    sx={{ bgcolor: "#222" }}
                  />
                  <Button
                    variant="outlined"
                    color="success"
                    onClick={handleSearch}
                  >
                    Find
                  </Button>
                </Stack>
              </Box>

              <Box>
                <Typography variant="caption" color="gray">
                  DELETE
                </Typography>
                <Stack direction="row" spacing={1}>
                  <TextField
                    label="Exact Name to Delete"
                    variant="outlined"
                    size="small"
                    fullWidth
                    value={deleteQuery}
                    onChange={(e) => setDeleteQuery(e.target.value)}
                    sx={{ bgcolor: "#222" }}
                  />
                  <Button
                    variant="contained"
                    color="warning"
                    onClick={handleDelete}
                  >
                    Delete
                  </Button>
                </Stack>
              </Box>
            </Stack>
          </Paper>

          <Paper sx={{ p: 3, bgcolor: "#181818" }}>
            <Typography variant="h6" fontWeight="bold" gutterBottom>
              Algorithms Lab
            </Typography>
            <Stack spacing={1}>
              {/* Disabled while the deferred fetch is in flight, so the first
                  click reads as loading rather than as a dead button. */}
              <Button
                size="small"
                variant="outlined"
                color="warning"
                disabled={isLoadingLyrics}
                startIcon={
                  isLoadingLyrics ? <CircularProgress size={14} color="inherit" /> : null
                }
                onClick={() => loadLyricsFromDatabase(false)}
              >
                {isLoadingLyrics ? "Loading lyrics…" : "Load DB Lyrics (Natural)"}
              </Button>
              <Button
                size="small"
                variant="outlined"
                color="error"
                disabled={isLoadingLyrics}
                onClick={() => loadLyricsFromDatabase(true)}
              >
                Load DB Lyrics (Sorted)
              </Button>
            </Stack>
            <Box sx={{ mt: 3, textAlign: "center" }}>
              <Typography variant="caption" color="gray">
                TREE HEIGHT
              </Typography>
              <Typography variant="h3" color="primary">
                {height}
              </Typography>
            </Box>
          </Paper>
        </Stack>

        {/* RIGHT VISUALIZER */}
        <Box sx={{ flexGrow: 1 }}>
          <Box sx={{ mb: 2, display: "flex", justifyContent: "center" }}>
            {/* --- FIXED TOGGLE GROUP --- */}
            <ToggleButtonGroup
              value={viewMode}
              exclusive
              onChange={(e, val) => val && setViewMode(val)}
              sx={{
                bgcolor: "#282828",
                borderRadius: "50px",
                p: "4px",
                border: "1px solid #333",
              }}
            >
              <ToggleButton
                value="BST"
                sx={{
                  borderRadius: "50px !important",
                  border: "none",
                  px: 3,
                  fontWeight: "bold",
                  textTransform: "none",
                  color: "gray",
                  "&.Mui-selected": {
                    color: "black",
                    bgcolor: "#1DB954", // Green for Standard
                    "&:hover": { bgcolor: "#1ed760" },
                  },
                }}
              >
                Standard BST
              </ToggleButton>
              <ToggleButton
                value="RBT"
                sx={{
                  borderRadius: "50px !important",
                  border: "none",
                  px: 3,
                  fontWeight: "bold",
                  textTransform: "none",
                  color: "gray",
                  "&.Mui-selected": {
                    color: "white",
                    bgcolor: "#FF5252", // Red for Red-Black
                    "&:hover": { bgcolor: "#ff7b7b" },
                  },
                }}
              >
                Red-Black Tree
              </ToggleButton>
            </ToggleButtonGroup>
          </Box>

          <TreeVisualizer
            root={currentTree.root}
            highlightKeys={highlightKeys}
            version={version}
            isAnimating={isAnimating}
          />
        </Box>
      </Stack>
    </Container>
  );
};

export default DictionaryPage;
