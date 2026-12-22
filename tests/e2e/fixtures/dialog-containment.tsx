import * as React from "react";
import { createRoot } from "react-dom/client";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "../../../packages/ui/components/shadcn/alert-dialog";
import { Button } from "../../../packages/ui/components/shadcn/button";
import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "../../../packages/ui/components/shadcn/command";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "../../../packages/ui/components/shadcn/dialog";
import {
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerHeader,
  DrawerTitle,
  DrawerTrigger,
} from "../../../packages/ui/components/shadcn/drawer";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "../../../packages/ui/components/shadcn/popover";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "../../../packages/ui/components/shadcn/sheet";

function ChildDialog({ opener }: { opener: string }) {
  return (
    <Dialog>
      <DialogTrigger render={<Button variant="outline">{opener}</Button>} />
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Confirm change</DialogTitle>
          <DialogDescription>Opened from another overlay.</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <DialogClose render={<Button variant="outline">Cancel</Button>} />
          <Button>Confirm</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function DialogContainmentFixture() {
  const [searchOpen, setSearchOpen] = React.useState(false);

  return (
    <>
      <a href="#main">Skip to main content</a>
      <nav aria-label="Primary">
        <a href="#home">Home</a> <a href="#crm">CRM</a>
      </nav>
      <main id="main" className="flex flex-col items-start gap-2">
        <Dialog>
          <DialogTrigger render={<Button>Open dialog</Button>} />
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Giving summary</DialogTitle>
              <DialogDescription>A form with several stops.</DialogDescription>
            </DialogHeader>
            <label>
              Name <input type="text" />
            </label>
            <a href="#provider-proof">Provider proof</a>
            <Popover>
              <PopoverTrigger
                render={<Button variant="outline">Open popover</Button>}
              />
              <PopoverContent>
                <Button variant="outline">Popover action</Button>
              </PopoverContent>
            </Popover>
            <ChildDialog opener="Open child dialog" />
            <DialogFooter>
              <Button>Save</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        <Sheet>
          <SheetTrigger render={<Button>Open sheet</Button>} />
          <SheetContent nestedDialogScrim>
            <SheetHeader>
              <SheetTitle>Contribution details</SheetTitle>
              <SheetDescription>A record drawer.</SheetDescription>
            </SheetHeader>
            <div className="flex flex-col gap-2 p-4">
              <a href="#notes">CRM notes</a>
              <ChildDialog opener="Open sheet child dialog" />
            </div>
          </SheetContent>
        </Sheet>

        <AlertDialog>
          <AlertDialogTrigger render={<Button>Open alert dialog</Button>} />
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Delete fund</AlertDialogTitle>
              <AlertDialogDescription>
                This cannot be undone.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Keep fund</AlertDialogCancel>
              <AlertDialogAction>Delete</AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>

        <Drawer>
          <DrawerTrigger render={<Button>Open drawer</Button>} />
          <DrawerContent>
            <DrawerHeader>
              <DrawerTitle>Filters</DrawerTitle>
              <DrawerDescription>A bottom drawer.</DrawerDescription>
            </DrawerHeader>
            <div className="flex gap-2 p-4">
              <Button variant="outline">Reset</Button>
              <Button>Apply</Button>
            </div>
          </DrawerContent>
        </Drawer>

        <Button onClick={() => setSearchOpen(true)}>Open search</Button>
        <CommandDialog
          open={searchOpen}
          onOpenChange={setSearchOpen}
          title="Search"
          commandLabel="Search pages"
        >
          <CommandInput placeholder="Search pages" />
          <CommandList>
            <CommandEmpty>No results.</CommandEmpty>
            <CommandGroup heading="Pages">
              <CommandItem>Home</CommandItem>
              <CommandItem>CRM</CommandItem>
            </CommandGroup>
          </CommandList>
        </CommandDialog>

        <Dialog modal={false}>
          <DialogTrigger render={<Button>Open non-modal dialog</Button>} />
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Notes</DialogTitle>
              <DialogDescription>The page stays usable.</DialogDescription>
            </DialogHeader>
          </DialogContent>
        </Dialog>

        <nav aria-label="Pagination" className="flex gap-2">
          <Button variant="outline">Previous page</Button>
          <Button variant="outline">Next page</Button>
        </nav>
      </main>
    </>
  );
}

const root = document.querySelector("#root");

if (!root) {
  throw new Error("Missing #root mount element.");
}

createRoot(root).render(<DialogContainmentFixture />);
